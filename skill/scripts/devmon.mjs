#!/usr/bin/env node
// devmon CLI. Phase 0: show, setup, doctor, rename, uninstall. Phase 1: spaces, new. Phase 2: eggs, statusline.
// Phase 2.5: ide, switch.
//   node devmon.mjs                                   show the active devmon
//   node devmon.mjs setup --detect-username           print the GitHub login from the gh CLI
//   node devmon.mjs setup --plan                      list every change setup will make
//   node devmon.mjs setup --apply --username <u> --source auto|manual
//   node devmon.mjs doctor
//   node devmon.mjs rename <name> | rename <devmon> <name>
//   node devmon.mjs uninstall --plan|--apply [--purge]
//   node devmon.mjs spaces [--json]                   spaces you can create an egg for from this directory
//   node devmon.mjs new <here | tool/app name>        create an egg (run from the session's directory)
//   node devmon.mjs eggs                              unhatched eggs, and hatched devmons waiting for a name
//   node devmon.mjs statusline [on|off --plan|--apply]
//   node devmon.mjs switch <devmon>                   make a devmon (or egg) the active one
//   node devmon.mjs roster | show <devmon> | stats <devmon> | log <devmon>   (phase 4: leveling)
//   node devmon.mjs form [devmon] <stage> | history [devmon]                 (phase 5: evolution)
//   node devmon.mjs moves [devmon] | learn [devmon] <slot> | skip [devmon]  (movesets)
//   node devmon.mjs stash <devmon> | swap <devmon> | pause | resume          (management, privacy)
//   node devmon.mjs reset --plan|--apply              start over: new Egg 0, keeps everything installed
//   node devmon.mjs list                              every slash command, grouped by phase, built or planned
//   node devmon.mjs ide [--json] | ide install|uninstall --plan|--apply [--targets id,...] [--editors code,cursor]
//                      [--user-data-dir <dir> --extensions-dir <dir>]   (an editor launched with its own folders)
// Add --color for ANSI colour (default: colour only when writing to a terminal).
// Run by a person in a terminal (the `devmon` command), commands that change things ask first ([y/N], numbered
// menus) instead of needing --plan/--apply; --yes accepts. Claude Code always passes --plan/--apply and asks itself.
import { waiting, restart } from './lib/files.mjs';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { existsSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OS, P, DATA_DIR, NODE } from './lib/paths.mjs';
import { loadState, saveState, newState, addEgg, activeDevmon, displayName, needsName, lastEvents, seenSpaces, readJSON, writeJSON, spaceName } from './lib/store.mjs';
import { eggCard, card, xpBar, statLine } from './lib/look.mjs';
import * as inst from './lib/install.mjs';
import * as spaces from './lib/spaces.mjs';
import { update, withLock, HATCH, adoptFiles } from './lib/incubate.mjs';
import { refreshLevels, computeAll, STATS, SOURCE_LABEL } from './lib/level.mjs';
import { describeMove } from './lib/moves.mjs';
import { captureTint, SURFACE_LABEL } from './lib/surface.mjs';
import * as ide from './lib/ide.mjs';
import { appTint } from './lib/colors.mjs';
import { LISTEN } from './lib/sensors.mjs';
import * as obs from './lib/obsidian.mjs';
import * as apps from './lib/apps.mjs';
import { findClaude, startDueDesigns, jobFor, FINAL_STAGE } from './lib/design.mjs';
import { statusText } from './lib/line.mjs';

const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const setFlag = (k, on = true) => { const i = argv.indexOf(k); if (on && i < 0) argv.push(k); if (!on && i >= 0) argv.splice(i, 1); };
const setOpt = (k, v) => { const i = argv.indexOf(k); if (i >= 0) argv[i + 1] = v; else argv.push(k, v); };
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const VALUE_FLAGS = ['--username', '--source', '--editors', '--targets', '--user-data-dir', '--extensions-dir'];
const positional = argv.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.includes(argv[i - 1]));
let [cmd = 'show', ...rest] = positional;
const color = flag('--color') || (process.stdout.isTTY && !flag('--plain'));
const out = (s = '') => console.log(s);

// ---------- terminal prompts (only when a person runs it) ----------
const interactive = process.stdin.isTTY && process.stdout.isTTY && !flag('--plan') && !flag('--apply');
let rl = null;
const ask = async (q) => { rl ??= createInterface({ input: process.stdin, output: process.stdout }); return (await rl.question(q)).trim(); };
const confirm = async (q) => flag('--yes') || /^y(es)?$/i.test(await ask(`${q} [y/N] `));
async function choose(q, options) {
  options.forEach((o, i) => out(`  ${i + 1}. ${o}`));
  const n = Number(await ask(`${q} `));
  return Number.isInteger(n) && n >= 1 && n <= options.length ? n - 1 : null;
}
// Show the plan, ask, then run the same command again to apply it.
async function planThenApply(run, question = 'Apply these changes?') {
  setFlag('--plan'); await run(); setFlag('--plan', false); out();
  if (!(await confirm(question))) { out('Nothing changed.'); return false; }
  setFlag('--apply'); await run(); return true;
}
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
// State changes run under the same lock as the background agent. Inside it, refuse() instead of fail(),
// so the lock is always released.
class Refusal extends Error { constructor(msg, code = 1) { super(msg); this.code = code; } }
const refuse = (msg, code) => { throw new Refusal(msg, code); };
function locked(fn) {
  let r;
  try { r = withLock(fn); } catch (e) { if (e instanceof Refusal) fail(e.message, e.code); throw e; }
  if (r === null) fail('devmon is busy updating; try again in a moment.');
  return r;
}
const findDevmon = (s, q) => s.devmons.find((d) => displayName(d)?.toLowerCase() === q.toLowerCase() || `egg ${d.eggNumber}` === q.toLowerCase() || d.name?.toLowerCase() === q.toLowerCase() || (d.kind !== 'starter' && d.space?.label?.toLowerCase() === q.toLowerCase()));
const mark = { ok: '✓', warn: '!', bad: '✗' };
function recentDevServers(minutes = 3) { // dev servers the agent saw in the last few minutes
  const f = join(P.events, `${new Date().toISOString().slice(0, 7)}.jsonl`), seen = new Map();
  try { for (const line of readFileSync(f, 'utf8').trim().split('\n').slice(-4000)) { const e = JSON.parse(line); if (e.kind === 'devserver' && Date.now() - Date.parse(e.t) < minutes * 60000) seen.set(e.repo, e); } } catch {}
  return [...seen.values()];
}
const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
// Bring minutes up to date and start any creature designs that are due, before showing anything.
const fresh = () => { try { update(); } catch {} try { refreshLevels(); } catch {} const s = loadState(); try { startDueDesigns(s); } catch {} return s; };
// Claude reads these lines and names each devmon (see SKILL.md).
const nameRequests = (s) => needsName(s).map((d) => `NEEDS NAME: Egg ${d.eggNumber} · ${d.space.type} · ${spaceName(d)} · ${d.space.element ?? 'Normal'}`);

// Every slash command, by phase. `built: false` = planned (see the roadmap doc / references/design.md).
const COMMANDS = [
  ['Setup', true, [['/devmon', 'Show your active devmon'], ['/devmon setup', 'Install tracking and get your starter egg'],
    ['/devmon doctor', 'Check that tracking works, with fixes'], ['/devmon rename <name>', 'Rename your active devmon (or: rename <devmon> <name>)'],
    ['/devmon uninstall', 'Remove tracking; keeps your devmons unless you purge'],
    ['/devmon reset', 'Start over with a new starter egg; keeps everything installed']]],
  ['Creation', true, [['/devmon spaces', 'Spaces you can give an egg from here'], ['/devmon new [here | <app> | <vault>]', 'Create an egg for a space'],
    ['/devmon new folder <path>', 'Create an egg for any other folder']]],
  ['Eggs', true, [['/devmon eggs', 'Egg progress, cracks, and devmons waiting for a name']]],
  ['Status line', true, [['/devmon statusline [on | off]', 'Your devmon in colour at the bottom of Claude Code']]],
  ['Editor', true, [['/devmon ide', 'Where the VS Code / Cursor extension is installed and loaded'], ['/devmon ide install', 'Install or update the extension'],
    ['/devmon ide uninstall', 'Remove the extension'], ['/devmon switch <devmon>', 'Make a devmon (or egg) your active one']]],
  ['Help', true, [['/devmon help', 'This list (or: /devmon list)']]],
  ['Leveling', true, [['/devmon roster', 'All your devmons, including stashed ones'], ['/devmon show <devmon>', 'Full card: creature, level, XP, stats'],
    ['/devmon stats <devmon>', 'Where each stat came from'], ['/devmon log <devmon>', 'Recent XP gains and level-ups']]],
  ['Evolution', true, [['/devmon form <devmon> <stage>', 'Show any unlocked form'], ['/devmon history <devmon>', 'Hatch date, evolutions, traits']]],
  ['Moves', true, [['/devmon moves <devmon>', 'Its three moves and any pending offer'], ['/devmon learn <devmon> <slot>', 'Learn the offered move into slot 1 or 2'],
    ['/devmon skip <devmon>', 'Skip the offered move for good']]],
  ['Management', true, [['/devmon stash <devmon>', 'Put a hatched devmon away, freeing its space'], ['/devmon swap <devmon>', 'Bring a stashed devmon back into its space'],
    ['/devmon discard <egg>', 'Remove an egg made for the wrong space']]],
  ['Apps', true, [['/devmon apps [filter]', 'Installed apps any of which can get a devmon (macOS)']]],
  ['Obsidian', true, [['/devmon obsidian', 'Your vaults, and whether devmon can see each one'], ['/devmon obsidian install | uninstall', 'Add or remove devmon\'s plugin inside Obsidian']]],
  ['Privacy', true, [['/devmon pause | resume', 'Stop and restart all tracking']]],
  ['Battles', false, [['/devmon battle <github-username>', 'Fight a wild devmon from someone\'s GitHub']]],
];

const USERNAME = /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} '\-]{0,19}$/u;

const commands = {
  eggs() {
    const s = fresh();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const eggs = s.devmons.filter((d) => (d.status === 'egg' || d.status === 'hatching') && !d.retired);
    const bar = (m) => { const f = Math.round((Math.min(m, HATCH) / HATCH) * 15); return '▰'.repeat(f) + '▱'.repeat(15 - f); };
    if (!eggs.length) out('No eggs right now.');
    else {
      out('Eggs:');
      for (const d of eggs) {
        const live = d.lastSignalAt && Date.now() - Date.parse(d.lastSignalAt) < 5 * 60000;
        const cracks = d.status === 'hatching' ? 'hatching…' : d.minutes >= 20 ? 'two cracks' : d.minutes >= 10 ? 'one crack' : 'no cracks';
        const note = d.status === 'hatching' ? '' // just "hatching…"; design details live in doctor
                                             : live ? '● active now' : `last signal ${ago(d.lastSignalAt)}`;
        out(`  Egg ${String(d.eggNumber).padEnd(3)} ${(d.kind === 'starter' ? 'starter' : d.space.type).padEnd(7)} ${spaceName(d).slice(0, 16).padEnd(16)} ${bar(d.minutes)} ${String(Math.min(d.minutes, HATCH)).padStart(2)}/${HATCH}  ${cracks.padEnd(10)}  ${note}`);
      }
    }
    const asks = nameRequests(s);
    if (asks.length) { out(); out('Hatched, waiting for a name:'); asks.forEach((l) => out(l)); }
  },

  statusline() {
    const sub = rest[0];
    if (!sub) {
      let st; try { st = inst.statuslineStatus(); } catch (e) { fail(e.message); }
      out(`Status line: ${st.on ? 'on' : 'off'}${st.on && st.kept ? ` (after your previous one: ${st.kept.command ?? st.kept.type})` : ''}${!st.on && st.other ? ` (you have another status line: ${st.other.command ?? st.other.type})` : ''}`);
      out(`Preview: ${statusText(loadState(), process.cwd(), false)}`);
      return;
    }
    if (!['on', 'off'].includes(sub)) fail('Use: statusline, statusline on, or statusline off.');
    try {
      if (flag('--plan')) { out(`devmon statusline ${sub} will:`); inst.statuslinePlan(sub === 'on').forEach((x, i) => out(`  ${i + 1}. ${x}`)); return; }
      if (!flag('--apply')) fail(`Use statusline ${sub} --plan first, then statusline ${sub} --apply.`);
      inst.statuslineSet(sub === 'on').forEach(([k, m]) => out(`${mark[k]} ${m}`));
    } catch (e) { fail(e.message); }
  },

  setup() {
    if (flag('--detect-username')) {
      let login = null;
      try { login = execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
      if (!login || !USERNAME.test(login)) fail('Could not detect a GitHub username (is the GitHub CLI `gh` installed and logged in?). Ask the user to type it.', 3);
      return out(login);
    }
    if (flag('--plan')) {
      const s = loadState();
      out('devmon setup will make these changes:');
      inst.plan().forEach((x, i) => out(`  ${i + 1}. ${x}`));
      out(s?.devmons.length ? `  ${inst.plan().length + 1}. Keep your existing devmons (${s.devmons.length}); no new starter egg`
                            : `  ${inst.plan().length + 1}. ${waiting(s).length ? `Make ${waiting(s)[0]} your starter (it came from a file, so there's no egg)` : 'Create your starter egg (Egg 0)'}`);
      return;
    }
    if (!flag('--apply')) fail('Use setup --plan first, then setup --apply --username <u> --source auto|manual.');
    const username = opt('--username'), source = opt('--source');
    if (!username || !USERNAME.test(username)) fail(`"${username ?? ''}" is not a valid GitHub username.`);
    if (!['auto', 'manual'].includes(source)) fail('--source must be auto or manual.');

    let results;
    try { results = inst.apply(); } catch (e) { fail(`Setup stopped: ${e.message}`); }
    let s, created = null;
    locked(() => {
      s = loadState();
      if (!s) s = newState(username, source);
      else if (s.username.toLowerCase() !== username.toLowerCase()) results.push(['warn', `Kept existing username ${s.username} (your devmons' looks are tied to it)`]);
      adoptFiles(s);
      if (!s.devmons.length) created = addEgg(s, 'starter', { type: 'broad', key: 'starter', label: 'Starter' });
      saveState(s);
      return true;
    });
    results.forEach(([k, m]) => out(`${mark[k]} ${m}`));
    out(created ? `✓ Starter egg created: Egg ${created.eggNumber}` : `✓ Existing devmons kept (${s.devmons.length})`);
    out();
    commands.show();
  },

  doctor() {
    const checks = [];
    const add = (k, m, fix) => checks.push([k, m, fix]);
    const s = loadState();
    add(s ? 'ok' : 'bad', s ? `State: ${s.devmons.length} devmon(s), GitHub @${s.username}` : 'No devmon state', s ? null : 'Run /devmon setup');
    const nodeMajor = +process.versions.node.split('.')[0];
    add(nodeMajor >= 18 ? 'ok' : 'bad', `Node ${process.versions.node} (${NODE})`, nodeMajor >= 18 ? null : 'Install Node 18 or newer');

    const ghp = inst.globalHooksPath();
    add(ghp === P.gitHooks && inst.gitWrappersOk() ? 'ok' : 'bad', `Git global hooks: ${ghp ?? 'not set'}`, ghp === P.gitHooks ? 'Hook files missing: run /devmon setup again' : 'Run /devmon setup');
    const repo = inst.inGitRepo(process.cwd());
    if (repo) {
      const local = inst.localHooksPath(repo);
      if (local) add('warn', `This repo sets its own hooks path (${local}), so git skips devmon's hooks here. Commits in this repo aren't tracked yet.`, 'A fallback for repos like this is planned');
    }
    const n = inst.claudeHooksInstalled();
    add(n === inst.CLAUDE_EVENT_COUNT ? 'ok' : 'bad', `Claude Code hooks: ${n}/${inst.CLAUDE_EVENT_COUNT}`, n === inst.CLAUDE_EVENT_COUNT ? null : 'Run /devmon setup');

    const ev = lastEvents();
    const age = (e) => (e ? Math.round((Date.now() - Date.parse(e.t)) / 60000) : null);
    const agentOk = inst.agent?.installed?.();
    const tick = age(ev.agent);
    add(agentOk && tick !== null && tick <= 3 ? 'ok' : agentOk ? 'warn' : 'bad',
        `Background agent: ${agentOk ? 'installed' : 'not installed'}${tick !== null ? `, last tick ${tick} min ago` : ', no ticks yet'}`,
        agentOk ? (tick === null || tick > 3 ? 'Wait a minute and check again; if it stays stale, run /devmon setup' : null) : 'Run /devmon setup');
    const targets = ide.targetsStatus();
    for (const t of targets) { // installed is not enough: the extension has to check in from that editor
      // a setup that never checked in while another setup of the same editor has the extension loaded is just unused
      const sibling = !t.checkin && targets.some((x) => x !== t && x.editor === t.editor && x.loaded);
      if (t.version && t.loaded) {
        const sn = t.checkin?.sensor; // what its typing sensor has seen since that window loaded
        add('ok', `${t.label} extension: ${t.version}, loaded${sn ? `; typing sensor: ${sn.changes} edit(s) seen, ${sn.recorded} recorded${sn.skipped ? `, ${sn.skipped} skipped (${sn.lastSkip})` : ''}${sn.lastError ? `, error: ${sn.lastError}` : ''}` : ''}`, null);
        if (t.checkin?.dataDir && t.checkin.dataDir !== DATA_DIR) add('bad', `${t.label} extension writes to ${t.checkin.dataDir}, not ${DATA_DIR}`, 'Run /devmon ide install again');
      }
      else if (t.version && sibling) add('ok', `${t.label} extension: ${t.version} installed (not opened since)`, null);
      else if (t.version && t.checkin) add('warn', `${t.label} extension: ${t.version} installed, but the window is still running ${t.checkin.version}`, 'Reload that window (Command Palette: "Developer: Reload Window")');
      else if (t.version && t.running) add('warn', `${t.label} extension: ${t.version} installed, but it hasn't loaded`, 'Reload that window (Command Palette: "Developer: Reload Window")');
      else if (t.version) add('ok', `${t.label} extension: ${t.version} installed (not opened since)`, null);
      else if (t.running) add('warn', `${t.label} is open, but the devmon extension isn't installed there${t.extensionsDir ? ` (it loads extensions from ${t.extDir})` : ''}`, 'Run /devmon ide install');
      else add('warn', `${t.label} extension: not installed`, 'Run /devmon ide install');
    }
    const dmn = readJSON(P.daemon, null), dmnLive = dmn && Date.now() - Date.parse(dmn.at) < 3 * 60000;
    add(dmnLive ? 'ok' : 'warn', dmnLive ? `Sensors: always-on agent running (watching ${dmn.folders.length} folder(s); app keystrokes ${dmn.keys ? 'available' : OS === 'darwin' ? 'unavailable on this Mac' : 'macOS only'})`
      : 'Sensors: the always-on agent isn\'t running, so folders, apps and dev servers aren\'t tracked', dmnLive ? null : 'Run /devmon setup to update the background agent');
    for (const d of (s?.devmons ?? []).filter((x) => x.space.type === 'folder' && !x.space.vault && !obs.isVault(x.space.root) && !x.stashed && dmnLive)) { // can the agent read each folder?
      const why = dmn.folderProblems?.[d.space.root];
      if (why === 'blocked') add('bad', `${displayName(d)}: macOS is blocking the background agent from reading ${d.space.root}`, 'Folders in Documents, Desktop, Downloads or iCloud Drive are protected; move the vault elsewhere (e.g. ~/Vaults) or see design.md > Sensors');
      else if (why) add('bad', `${displayName(d)}: can't watch ${d.space.root} (${why})`, null);
      else if (!dmn.folders.includes(d.space.root)) add('warn', `${displayName(d)}: the agent isn't watching ${d.space.root} yet`, 'Give it a minute, or run /devmon setup to restart the agent');
      else {
        const fs_ = dmn.folderStats?.[d.space.root], drops = Object.entries(fs_?.dropped ?? {}).map(([k, v]) => `${v} ${k}`).join(', ');
        add(fs_?.recorded ? 'ok' : 'warn', `${displayName(d)}: watching ${d.space.root}; macOS reported ${fs_?.reported ?? 0} change(s), ${fs_?.recorded ?? 0} recorded${drops ? ` (dropped: ${drops})` : ''}`,
            fs_?.reported ? null : 'Edit a note, wait 10 seconds and check again. If it stays at 0, macOS isn\'t delivering changes for this folder to the agent');
      }
    }
    for (const v of obs.vaults()) { // Obsidian vaults are tracked by devmon's plugin inside Obsidian
      const p = obs.pluginStatus(v.path), d = (s?.devmons ?? []).find((x) => x.space.root === v.path && !x.stashed), who = d ? `${displayName(d)} (${v.name})` : `Vault ${v.name}`;
      if (!p.version) { if (d) add('bad', `${who}: devmon's Obsidian plugin isn't installed`, 'Run /devmon obsidian install'); continue; }
      if (!p.enabled) add('bad', `${who}: devmon's Obsidian plugin is installed but switched off`, 'Run /devmon obsidian install');
      else if (p.version !== p.latest) add('warn', `${who}: Obsidian plugin ${p.version} installed, ${p.latest} available`, 'Run /devmon obsidian install, then restart Obsidian');
      else if (!p.reporting) add('warn', `${who}: Obsidian plugin installed but not running yet`, 'Restart Obsidian (or Command Palette: "Reload app without saving")');
      else add(p.checkin.sensor?.recorded || !d ? 'ok' : 'warn', `${who}: Obsidian plugin running; ${p.checkin.sensor?.seen ?? 0} change(s) seen, ${p.checkin.sensor?.recorded ?? 0} recorded${p.checkin.sensor?.lastError ? `, error: ${p.checkin.sensor.lastError}` : ''}`,
          p.checkin.sensor?.seen ? null : 'Edit a note; it shows up here within a minute');
    }
    for (const d of (s?.devmons ?? []).filter((x) => x.space.type === 'app' && !x.stashed)) { // app devmons: has typing reached them?
      const last = d.lastSignalAt, ear = LISTEN.has(d.space.bundle);
      add(last ? 'ok' : 'warn', `${displayName(d)} (${d.space.label}): ${last ? `last ${ear ? 'activity' : 'keystrokes'} ${ago(last)}` : ear ? 'nothing heard yet' : 'no keystrokes seen yet'}`, last ? null : ear ? `Play something in ${d.space.label}; it shows up here within a minute` : `Type something while ${d.space.label} is in front`);
    }
    const servers = recentDevServers();
    if (servers.length) add('ok', `Dev servers running: ${servers.map((x) => `${x.server} in ${x.repo.split(/[\\/]/).pop()}`).join(', ')}`, null);
    for (const [src, label] of [['git', 'Last commit event'], ['claude-code', 'Last Claude Code event'], ['editor', 'Last editor event']])
      add(ev[src] ? 'ok' : 'warn', `${label}: ${ev[src] ? `${age(ev[src])} min ago` : 'none yet'}`, null);
    if (existsSync(P.paused)) add('warn', `devmon is paused (since ${ago(readFileSync(P.paused, 'utf8').trim())}); nothing is being recorded`, 'Run /devmon resume');
    const shim = inst.shimState();
    add(shim === 'ours' && inst.binOnPath() ? 'ok' : 'warn', `devmon command: ${shim === 'ours' ? P.shim : shim === 'other' ? `${P.shim} belongs to something else` : 'not installed'}${shim === 'ours' && !inst.binOnPath() ? ' (not on your PATH)' : ''}`,
        shim === 'missing' ? 'Run /devmon setup' : shim === 'ours' && !inst.binOnPath() ? inst.pathHint() : null);
    const claudeBin = findClaude();
    add(claudeBin ? 'ok' : 'bad', `claude command (for creature design): ${claudeBin ?? 'not found'}`, claudeBin ? null : 'Run /devmon setup from Claude Code so devmon can record where claude is');
    for (const d of s?.devmons ?? []) { // every background job: hatch designs, evolutions, move offers
      const job = jobFor(d); if (!job) continue;
      const j = d.design || {}, what = { hatch: 'creature design', evolve: `evolution to stage ${d.evolving?.to}`, move: `new move for Lv.${d.offer?.level}`, signature: 'signature move rework (so it deals damage)' }[job];
      const when = j.nextAt ? Math.max(1, Math.round((Date.parse(j.nextAt) - Date.now()) / 60000)) : null;
      add(j.status === 'retry' ? 'warn' : 'ok', `${displayName(d)} ${what}: ${j.status === 'retry' ? `failed ${j.attempts}x (${j.lastError}); retrying in ${when} min` : j.status === 'running' ? 'in progress' : 'queued'}`,
          j.status === 'retry' ? `See ${P.logs}/design.log; it retries on its own` : null);
    }
    if (existsSync(P.skillEnv)) add('warn', 'Token file is still in the skill folder', `Move it to ${P.env} (setup does this when ${P.env} doesn't exist)`);

    try { update(); } catch {}
    for (const d of loadState()?.devmons ?? []) {
      const why = d.kind === 'starter' ? null : spaces.unreachable(d.space);
      const progress = d.status === 'egg' ? `${Math.min(d.minutes, HATCH)}/${HATCH} min` : d.status;
      add(why ? 'bad' : 'ok', `${displayName(d)} (${spaceName(d)}): ${why ? `can't track, ${why}` : `${progress}, last signal ${ago(d.lastSignalAt)}`}`, null);
    }

    for (const [k, m, fix] of checks) out(`${mark[k]} ${m}${fix && k !== 'ok' ? `\n    → ${fix}` : ''}`);
    const sp = seenSpaces();
    out(`\nSpaces seen so far: ${[...sp.tools, ...sp.repos].join(', ') || 'none yet (they appear once you work with tracking on)'}`);
    out(`Data: ${DATA_DIR} · OS: ${OS}`);
  },

  rename() {
    const msg = locked(() => {
      const s = loadState();
      if (!s?.devmons.length) refuse("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
      let target = activeDevmon(s), name = rest.join(' ').trim();
      if (rest.length >= 2) { // "<devmon> <name>": longest prefix that names an existing devmon
        for (let i = rest.length - 1; i >= 1; i--) { const t = findDevmon(s, rest.slice(0, i).join(' ')); if (t) { target = t; name = rest.slice(i).join(' ').trim(); break; } }
      }
      if (!name) refuse('Usage: /devmon rename <name>  or  /devmon rename <devmon> <name>');
      if (target.status === 'egg') refuse(`Egg ${target.eggNumber} can't be renamed yet. It hatches after 30 active minutes in its space. You can name it after it hatches.`, 2);
      if (!NAME.test(name)) refuse('Names are 1-20 characters: letters, numbers, spaces, hyphens and apostrophes, starting with a letter or number.');
      if (s.devmons.some((d) => d !== target && d.name?.toLowerCase() === name.toLowerCase())) refuse(`You already have a devmon named ${name}.`);
      const old = displayName(target); target.name = name; saveState(s);
      return `✓ ${old} is now ${name}.`;
    });
    out(msg);
  },

  switch() {
    const q = rest.join(' ').trim();
    if (!q) fail('Say which devmon: /devmon switch <name or Egg N>.');
    const msg = locked(() => {
      const s = loadState();
      if (!s?.devmons.length) refuse("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
      const d = findDevmon(s, q);
      if (!d) refuse(`No devmon called "${q}". Your devmons: ${s.devmons.map(displayName).join(', ')}.`, 2);
      if (d.stashed) refuse(`${displayName(d)} is stashed. Bring it back with /devmon swap ${displayName(d)}.`, 2);
      if (d.id === s.activeId) return `${displayName(d)} is already your active devmon.`;
      s.activeId = d.id; saveState(s);
      return `✓ ${displayName(d)} is now your active devmon.`;
    });
    out(msg);
    commands.show();
  },

  spaces() {
    const s = loadState();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const owner = (key) => s.devmons.find((d) => d.space.key === key && !d.stashed);
    const hereKey = spaces.here().key;
    const rows = spaces.listFromHere().map((sp) => {
      const o = owner(sp.key), why = o ? null : spaces.unreachable(sp);
      return { kind: sp.vault ? 'vault' : sp.type, label: sp.label, key: sp.key, element: sp.element, cmd: sp.key === hereKey ? 'here' : sp.label,
               status: o ? `has ${displayName(o)}` : why ? `can't track: ${why}` : 'available', available: !o && !why };
    });
    const starter = s.devmons.find((d) => d.kind === 'starter');
    if (flag('--json') && flag('--all')) return out(JSON.stringify({ cwd: process.cwd(), spaces: spaces.options(s) })); // the editor's Create devmon menu
    if (flag('--json')) return out(JSON.stringify({ cwd: process.cwd(), spaces: rows }, null, 2));
    out(`Spaces from ${process.cwd()}:`);
    const cap = (t) => t[0].toUpperCase() + t.slice(1);
    for (const r of rows) out(`  ${cap(r.kind).padEnd(7)} ${r.label.padEnd(18)} ${r.status}${r.available ? `  → /devmon new ${r.cmd}` : ''}`);
    out('  Any other folder: /devmon new folder <path>');
    if (OS === 'darwin') out('  Any app: /devmon new <app name> (see /devmon apps)');
    if (starter) out(`  ${'Starter'.padEnd(7)} ${'Starter'.padEnd(18)} has ${displayName(starter)}`);
  },

  new() {
    const s = loadState();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const query = rest.join(' ');
    if (!query) fail('Say which space: /devmon new here, a vault name, folder <path>, or a tool/app name. Run /devmon spaces to see options.');
    const { space, error } = spaces.resolveSpace(query);
    if (error) fail(error, 2);
    const why = spaces.unreachable(space);
    if (why) fail(`Can't create an egg for ${space.label}: ${why}`, 2);
    const tint = appTint(space) ?? captureTint();
    const d = locked(() => {
      const st = loadState();
      const o = st.devmons.find((x) => x.space.key === space.key && !x.stashed);
      if (o) refuse(`${space.label} already has ${displayName(o)}. Each space gets one devmon.`, 2);
      const { installed, ...stored } = space; // functions don't belong in state
      const egg = addEgg(st, 'scoped', stored);
      egg.tint = tint;
      saveState(st);
      return egg;
    });
    out(`✓ Egg ${d.eggNumber} created for ${space.label}. It hatches after 30 active minutes there.`);
    const surf = SURFACE_LABEL[tint.surface];
    out(tint.own ? `  Colours: ${space.label}'s own.` : space.type !== 'app' ? '  Colours: picked to suit the creature when it hatches; until then the egg wears your theme.' : tint.pending ? `  Colours: ${surf}'s theme isn't known yet; it's captured the first time the devmon extension runs in ${surf}.`
                     : `  Colours: tinted from ${surf}'s theme (${tint.theme}), captured now and kept.`);
    out();
    out(eggCard(d, color));
  },

  ide() {
    const sub = rest[0];
    const filter = opt('--editors')?.split(',').map((x) => x.trim()).filter(Boolean);
    if (filter?.some((e) => !ide.EDITORS[e])) fail(`Unknown editor in --editors. Use code and/or cursor.`);
    const ud = opt('--user-data-dir'), ext = opt('--extensions-dir');
    let extra = [];
    if (ud || ext) { // an editor launched with its own folders, given by hand
      const eds = filter ?? Object.keys(ide.EDITORS).filter((e) => ide.findEditor(e));
      if (eds.length !== 1) fail('Say which editor these folders belong to: add --editors cursor (or code).');
      extra = [ide.makeTarget(eds[0], ud, ext)];
    }
    const status = ide.targetsStatus(extra).filter((t) => !filter || filter.includes(t.editor));
    const describe = (t) => !t.version ? (t.running ? 'not installed (open right now)' : 'not installed')
      : t.loaded ? `installed ${t.version}, loaded (checked in ${ago(t.checkin.at)})`
      : t.checkin ? `installed ${t.version}, still running ${t.checkin.version}: reload the window`
      : t.running ? `installed ${t.version}, hasn't loaded yet: reload the window` : `installed ${t.version}, not opened since`;
    if (!sub) {
      if (flag('--json')) return out(JSON.stringify(status.map(({ id, label, editor, extDir, userDataDir, version, running, loaded }) => ({ id, label, editor, extDir, userDataDir, version, running, loaded })), null, 2));
      if (!status.length) return out('No VS Code or Cursor found. Install one, or add its command-line tool to your PATH.');
      out('Editors:');
      for (const t of status) out(`  ${t.label.padEnd(44)} ${describe(t)}`);
      return;
    }
    if (!['install', 'uninstall'].includes(sub)) fail('Use: ide, ide install, or ide uninstall.');
    const ids = opt('--targets')?.split(',').map((x) => x.trim()).filter(Boolean);
    const unknownIds = ids?.filter((i) => !status.some((t) => t.id === i)) ?? [];
    if (unknownIds.length) fail(`Unknown target: ${unknownIds.join(', ')}. Run /devmon ide to see them.`);
    const targets = status.filter((t) => (ids ? ids.includes(t.id) : sub === 'install' || t.version));
    if (!targets.length) fail(sub === 'install' ? 'No VS Code or Cursor found.' : 'The devmon extension isn\'t installed in any editor.');
    if (flag('--plan')) {
      out(`devmon ide ${sub} will:`);
      if (sub === 'install') {
        out(`  1. Build the devmon extension (.vsix) into ${P.ide}`);
        targets.forEach((t, i) => out(`  ${i + 2}. ${t.version ? 'Update' : 'Install'} it in ${t.label}   [${t.id}]`));
        out(`  ${targets.length + 2}. You reload each editor window afterwards (Command Palette: "Developer: Reload Window")`);
      } else targets.forEach((t, i) => out(`  ${i + 1}. Remove it from ${t.label}   [${t.id}]`));
      return;
    }
    if (!flag('--apply')) fail(`Use ide ${sub} --plan first, then ide ${sub} --apply [--targets id,...].`);
    const rec = readJSON(P.install, {});
    const saved = new Map(ide.savedTargets().map((t) => [t.id, t]));
    if (sub === 'install') {
      const { path, version } = ide.buildVsix();
      out(`✓ Built ${path}`);
      for (const t of targets) {
        try { const v = ide.install(t, path); out(`✓ ${t.label}: installed ${v ?? version}`); saved.set(t.id, t); }
        catch (err) { out(`✗ ${t.label}: ${String(err.stderr || err.message).trim().split('\n').pop()}`); }
      }
      out('Reload each editor window to load it (Command Palette: "Developer: Reload Window").');
    } else {
      for (const t of targets) {
        try { ide.uninstall(t); out(`✓ ${t.label}: removed`); saved.delete(t.id); }
        catch (err) { out(`✗ ${t.label}: ${String(err.stderr || err.message).trim().split('\n').pop()}`); }
      }
    }
    rec.ide = { targets: [...saved.values()].map(({ editor, userDataDir, extensionsDir }) => ({ editor, userDataDir, extensionsDir })) };
    if (existsSync(P.install)) writeJSON(P.install, rec);
  },

  list() {
    const width = Math.max(...COMMANDS.filter(([, built]) => built).flatMap(([, , cmds]) => cmds.map(([c]) => c.length)));
    out('Every devmon command:');
    for (const [group, , cmds] of COMMANDS.filter(([, built]) => built)) { out(`  ${group}`); for (const [c, what] of cmds) out(`    ${c.padEnd(width)}  ${what}`); }
  },

  reset() {
    const s = loadState();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    if (flag('--plan')) {
      out('devmon reset will:');
      out(`  1. Delete your ${s.devmons.length} devmon(s) and eggs: ${s.devmons.map(displayName).join(', ')}`);
      out('  2. Delete the activity history, egg progress and creature design logs');
      const f = s.devmons.filter((d) => d.file), egg = s.devmons.some((d) => d.kind === 'starter' && !d.file) || !f.length;
      out(`  3. ${[egg && 'Create a fresh starter egg (Egg 0) that looks nothing like the old one', f.length && `Start ${f.map((d) => d.name).join(' and ')} again at Lv.1 (from a file, so it keeps its look)`].filter(Boolean).join('. ')}`);
      out(`Keeps: hooks, background agent, editor extension, status line, GitHub token, and @${s.username}.`);
      return;
    }
    if (!flag('--apply')) fail('Use reset --plan first, then reset --apply.');
    const fresh = locked(() => {
      const st = loadState();
      const next = newState(st.username, st.usernameSource, (st.generation || 0) + 1);
      if (st.devmons.some((d) => d.kind === 'starter' && !d.file) || !st.devmons.some((d) => d.file)) addEgg(next, 'starter', { type: 'broad', key: 'starter', label: 'Starter' });
      // history and anything keyed to the old devmons; install state, themes and the token stay
      if (existsSync(P.events)) for (const f of readdirSync(P.events)) rmSync(join(P.events, f), { force: true });
      for (const f of [P.incubator, join(P.logs, 'design.log')]) rmSync(f, { force: true });
      rmSync(P.notified, { recursive: true, force: true }); // devmon ids restart at d0, so old notices must go
      restart(); adoptFiles(next);
      saveState(next);
      return next;
    });
    out(`✓ Reset done. ${fresh.devmons[0].file ? `${fresh.devmons[0].name} starts again at Lv.1.` : 'Your new starter egg is ready.'}`);
    out();
    out((fresh.devmons[0].file ? card : eggCard)(fresh.devmons[0], color));
  },

  roster() {
    const s = fresh();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    out('Your devmons:');
    for (const d of s.devmons) {
      const what = d.status === 'egg' ? `egg ${Math.min(d.minutes || 0, HATCH)}/${HATCH} min` : d.status === 'hatching' ? 'hatching…'
        : `Lv.${d.level ?? 1}  ${xpBar(d, 10)}  ${statLine(d) ?? ''}${d.stashed ? '  (stashed)' : ''}`;
      out(`  ${d.id === s.activeId ? '▸' : d.stashed ? '·' : ' '} ${displayName(d).slice(0, 18).padEnd(18)} ${spaceName(d).slice(0, 16).padEnd(16)} ${what}`);
    }
    out(`\n▸ active${s.devmons.some((d) => d.stashed) ? '  · stashed' : ''} · switch with /devmon switch <devmon>`);
  },

  show() {
    const s = fresh(), q = rest.join(' ').trim();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const d = q ? findDevmon(s, q) : activeDevmon(s);
    if (!d) fail(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
    out(card(d, color));
    const asks = nameRequests(s); if (asks.length) { out(); asks.forEach((l) => out(l)); }
  },

  stats() {
    const s = fresh(), q = rest.join(' ').trim();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const d = q ? findDevmon(s, q) : activeDevmon(s);
    if (!d) fail(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
    if (d.status !== 'hatched') fail(`${displayName(d)} hasn't hatched yet, so it has no stats.`, 2);
    const r = computeAll(s)[d.id];
    out(`${displayName(d)}  Lv.${r.level}  ${r.xp} XP total`);
    for (const st of STATS) {
      const f = r.statFrom[st], src = Object.entries(f.sources).sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 0.5).map(([k, v]) => `${Math.round(v)} from ${SOURCE_LABEL[k]}`);
      out(`  ${st.toUpperCase().padEnd(4)} ${String(r.stats[st]).padStart(4)}   ${[`${f.hatch} at hatch`, `${f.levels} from levels`, ...(f.evolution ? [`${f.evolution} from evolving`] : []), ...src].join(', ')}`);
    }
  },

  log() {
    const s = fresh(), q = rest.join(' ').trim();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const d = q ? findDevmon(s, q) : activeDevmon(s);
    if (!d) fail(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
    if (d.status !== 'hatched') fail(`${displayName(d)} hasn't hatched yet; /devmon eggs shows its progress.`, 2);
    const r = computeAll(s)[d.id];
    out(`${displayName(d)}: recent XP`);
    if (!r.log.length) out('  No XP yet. It comes from activity in its space after hatching.');
    for (const e of r.log.slice(-10)) {
      const ups = r.levelUps.filter((u) => u.day === e.day).map((u) => u.level);
      const top = Object.entries(e.sources).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${Math.round(v)} ${SOURCE_LABEL[k]}`).join(', ');
      out(`  ${e.day}  +${String(e.xp).padStart(3)} XP${e.capped ? ' (daily cap)' : ''}  ${top}${ups.length ? `  ⬆ Lv.${ups.join(', Lv.')}` : ''}`);
    }
  },

  form() {
    const stage = Number(rest.at(-1)), q = rest.slice(0, -1).join(' ').trim();
    if (!Number.isInteger(stage)) fail('Say which stage: /devmon form <devmon> <stage>, e.g. /devmon form Voltpaw 1.');
    const msg = locked(() => {
      const s = loadState();
      const d = q ? findDevmon(s, q) : activeDevmon(s);
      if (!d) refuse(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
      const forms = d.forms ?? (d.creature ? [{ ...d.creature, stage: d.stage || 1 }] : []);
      if (!forms.some((f) => f.stage === stage)) refuse(`${displayName(d)} has unlocked stage${forms.length === 1 ? '' : 's'} ${forms.map((f) => f.stage).join(', ') || 'none yet'}.`, 2);
      d.forms ??= forms; d.formShown = stage; saveState(s);
      return `✓ ${displayName(d)} now shows its stage ${stage} form (${forms.find((f) => f.stage === stage).type}).`;
    });
    out(msg);
    rest = q ? [q] : []; // show the devmon that just changed
    commands.show();
  },

  history() {
    const s = fresh(), q = rest.join(' ').trim();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const d = q ? findDevmon(s, q) : activeDevmon(s);
    if (!d) fail(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
    const day = (t) => String(t).slice(0, 10), lines = [[d.createdAt, d.file ? 'Added from a file' : `Egg ${d.eggNumber} created (${spaceName(d)})`]];
    const change = (c) => (!c ? '' : c.replaced ? ` · ${c.replaced} replaced by ${c.added}` : ` · gained ${c.added}`);
    for (const h of d.history ?? []) {
      if (h.kind === 'designed') lines.push([h.t, `Hatched as a ${h.type}${h.traits?.length ? ` · trait: ${h.traits.join(', ')}` : ''}`]);
      if (h.kind === 'evolved') lines.push([h.t, `Evolved to stage ${h.stage}: ${h.type}${change(h.traitChange)}`]);
      if (h.kind === 'signatureReworked') lines.push([h.t, `Signature move reworked to deal damage: ${h.from} → ${h.to}`]);
    }
    if (d.status === 'hatched') { const r = computeAll(s)[d.id]; for (const u of r?.levelUps ?? []) if (u.level === 10 || u.level % 25 === 0) lines.push([`${u.day}T23:59`, `Reached Lv.${u.level}`]); }
    if (d.evolving) lines.push([d.evolving.since, `Evolving to stage ${d.evolving.to}…`]);
    out(`${displayName(d)}: history`);
    for (const [t, what] of lines.sort((a, b) => String(a[0]).localeCompare(String(b[0])))) out(`  ${day(t)}  ${what}`);
    if (d.essence) out(`\nEssence: ${d.essence.concept} (${d.essence.motifs.join(', ')}). Grows: ${d.essence.growth}`);
    if (d.traits?.length) out(`${d.essence ? '' : '\n'}Traits: ${d.traits.join(', ')}`);
    if ((d.forms?.length ?? 0) > 1) out(`Forms: ${d.forms.map((f) => `${f.stage} ${f.type}`).join(' · ')}  (show one with /devmon form ${d.name} <stage>)`);
  },

  moves() {
    const s = fresh(), q = rest.join(' ').trim();
    if (!s) fail("You don't have a devmon yet. Run /devmon setup to get your starter egg.");
    const d = q ? findDevmon(s, q) : activeDevmon(s);
    if (!d) fail(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
    if (d.status !== 'hatched') fail(`${displayName(d)} hasn't hatched yet; its signature move comes with its creature.`, 2);
    const sig = d.moves?.find((m) => m.signature), others = (d.moves || []).filter((m) => !m.signature);
    out(`${displayName(d)}: moves`);
    if (sig) out(`  ★ ${sig.name.padEnd(20)} ${describeMove(sig)}`); // only the moves it has
    for (const m of others) out(`    ${m.name.padEnd(20)} ${describeMove(m)}`);
    if (d.offer?.status === 'ready') {
      const m = d.offer.move;
      out(`\nNew move offered at Lv.${d.offer.level}: ${m.name} (${describeMove(m)})`);
      if (m.description) out(`  ${m.description}`);
      out(`  ${others.map((m, i) => `/devmon learn ${d.name} ${i + 1} replaces ${m.name}`).join('; ')}; /devmon skip ${d.name} skips it. Skipped or replaced moves are gone for good.`);
    } else if (d.offer?.status === 'queued') out(`\nA new move for Lv.${d.offer.level} is being invented.`);
    else out(`\nNext move offer at Lv.${(Math.floor((d.level || 1) / 5) + 1) * 5}.`);
  },

  learn() {
    const slot = Number(rest.at(-1)), q = rest.slice(0, -1).join(' ').trim();
    if (![1, 2].includes(slot)) fail('Say which slot: /devmon learn <devmon> 1 or 2.');
    const msg = locked(() => {
      const s = loadState(), d = q ? findDevmon(s, q) : activeDevmon(s);
      if (!d) refuse(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
      if (d.offer?.status !== 'ready') refuse(`${displayName(d)} has no move waiting to be learned.`, 2);
      const others = (d.moves || []).filter((m) => !m.signature), old = others[slot - 1], move = d.offer.move;
      others[slot - 1] = move;
      d.moves = [...(d.moves || []).filter((m) => m.signature), ...others.filter(Boolean)];
      (d.history ??= []).push({ t: new Date().toISOString(), kind: 'learned', move: move.name, level: move.level, replaced: old?.name });
      d.offer = null; saveState(s);
      return `✓ ${displayName(d)} learned ${move.name}${old ? `, replacing ${old.name} (gone for good)` : ''}.`;
    });
    out(msg);
  },

  skip() {
    const q = rest.join(' ').trim();
    const msg = locked(() => {
      const s = loadState(), d = q ? findDevmon(s, q) : activeDevmon(s);
      if (!d) refuse(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
      if (d.offer?.status !== 'ready') refuse(`${displayName(d)} has no move waiting.`, 2);
      (d.history ??= []).push({ t: new Date().toISOString(), kind: 'skipped', move: d.offer.move.name });
      const name = d.offer.move.name; d.offer = null; saveState(s);
      return `✓ ${displayName(d)} skipped ${name}. It won't be offered again.`;
    });
    out(msg);
  },

  stash() {
    const q = rest.join(' ').trim();
    if (!q) fail('Say which devmon: /devmon stash <devmon>.');
    const msg = locked(() => {
      const s = loadState(), d = findDevmon(s, q), now = new Date().toISOString();
      if (!d) refuse(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
      if (d.kind === 'starter') refuse('The starter is permanent and can\'t be stashed.', 2);
      if (d.status !== 'hatched') refuse(`${displayName(d)} is an egg; eggs can't be stashed.`, 2);
      if (d.stashed) refuse(`${displayName(d)} is already stashed.`, 2);
      d.stashed = true; (d.stashPeriods ??= []).push({ from: now });
      if (d.offer) { (d.history ??= []).push({ t: now, kind: 'offerLost', move: d.offer.move?.name }); d.offer = null; }
      (d.history ??= []).push({ t: now, kind: 'stashed' });
      let shown = '';
      if (s.activeId === d.id) { // show whatever is available: a hatched devmon, then an egg, then the starter
        const pick = s.devmons.filter((x) => !x.stashed && x.kind !== 'starter').sort((a, b) => (b.status === 'hatched') - (a.status === 'hatched') || String(b.lastSignalAt).localeCompare(String(a.lastSignalAt)))[0]
          ?? s.devmons.find((x) => x.kind === 'starter');
        s.activeId = pick.id; shown = ` ${displayName(pick)} is now your active devmon.`;
      }
      saveState(s);
      return `✓ ${displayName(d)} is stashed: it keeps its level and forms but earns nothing until swapped back. ${d.space.label} is free for a new egg (/devmon new here from there).${shown}`;
    });
    out(msg);
  },

  swap() {
    const q = rest.join(' ').trim();
    if (!q) fail('Say which stashed devmon to bring back: /devmon swap <devmon>.');
    const msg = locked(() => {
      const s = loadState(), d = findDevmon(s, q), now = new Date().toISOString();
      if (!d) refuse(`No devmon called "${q}". Run /devmon roster to see them.`, 2);
      if (!d.stashed) refuse(`${displayName(d)} isn't stashed.`, 2);
      const there = s.devmons.find((x) => x.id !== d.id && x.space.key === d.space.key && !x.stashed);
      if (there && there.status !== 'hatched') refuse(`${d.space.label} has ${displayName(there)} incubating; swap once it hatches (eggs can't be stashed).`, 2);
      let swapped = '';
      if (there) {
        there.stashed = true; (there.stashPeriods ??= []).push({ from: now });
        if (there.offer) there.offer = null;
        (there.history ??= []).push({ t: now, kind: 'stashed' });
        if (s.activeId === there.id) s.activeId = d.id;
        swapped = ` ${displayName(there)} went into the stash.`;
      }
      d.stashed = false; const p = d.stashPeriods?.at(-1); if (p && !p.to) p.to = now;
      (d.history ??= []).push({ t: now, kind: 'swapped' });
      saveState(s);
      return `✓ ${displayName(d)} is back in ${d.space.label} and earning again.${swapped}`;
    });
    out(msg);
  },

  // Installed apps any of which can get a devmon (macOS): name, bundle ID, and whether one already tracks it.
  apps() {
    const filter = rest.join(' ').trim().toLowerCase(), s = loadState();
    if (OS !== 'darwin') return out('App tracking is only available on macOS.');
    const list = apps.installedApps().filter((a) => !filter || a.name.toLowerCase().includes(filter) || a.bundle.toLowerCase().includes(filter));
    if (!list.length) return out(filter ? `No installed app matches "${filter}".` : 'No apps found in /Applications or ~/Applications.');
    out(`${filter ? `Apps matching "${filter}"` : 'Installed apps'} (any of them can get a devmon):`);
    for (const a of list) {
      const d = s?.devmons.find((x) => x.space.key === apps.appKey(a.bundle) && !x.stashed);
      const label = apps.appSpace(a).label;
      out(`  ${label.slice(0, 26).padEnd(26)} ${d ? `has ${displayName(d)}` : `→ /devmon new ${label}`}`);
    }
    out('\nIt counts keystrokes while that app is in front, and for music and podcast apps, minutes they\'re playing (never content, never other apps).');
  },

  // Remove an egg made by mistake (wrong space). Eggs only: hatched devmons can be stashed instead, the starter is permanent.
  discard() {
    const q = rest.join(' ').trim();
    if (!q) fail('Say which egg: /devmon discard Egg <n>.');
    const s0 = loadState(), d0 = s0 && findDevmon(s0, q);
    if (!d0) fail(`No egg called "${q}". Run /devmon eggs to see them.`, 2);
    if (d0.kind === 'starter') fail('The starter egg is permanent.', 2);
    if (d0.status !== 'egg') fail(`${displayName(d0)} ${d0.status === 'hatching' ? 'is hatching' : 'has hatched'}; only eggs can be discarded (hatched devmons can be stashed).`, 2);
    if (flag('--plan')) return out(`devmon discard will permanently remove ${displayName(d0)} (${spaceName(d0)}, ${Math.min(d0.minutes || 0, HATCH)}/${HATCH} min). Its space becomes free for a new egg; egg numbers aren't reused.`);
    if (!flag('--apply')) fail('Use discard --plan first, then --apply.');
    const msg = locked(() => {
      const s = loadState(), i = s.devmons.findIndex((x) => x.id === d0.id);
      if (i < 0 || s.devmons[i].status !== 'egg') refuse(`${displayName(d0)} can't be discarded anymore.`, 2);
      const [gone] = s.devmons.splice(i, 1);
      let shown = '';
      if (s.activeId === gone.id) { const pick = s.devmons.find((x) => !x.stashed && x.status === 'hatched' && x.kind !== 'starter') ?? s.devmons.find((x) => x.kind === 'starter'); s.activeId = pick?.id ?? null; shown = pick ? ` ${displayName(pick)} is now your active devmon.` : ''; }
      saveState(s);
      return `✓ ${displayName(gone)} (${spaceName(gone)}) is gone.${shown}`;
    });
    out(msg);
  },

  // Obsidian: vaults found automatically; devmon's plugin inside Obsidian reports note activity for vault devmons.
  obsidian() {
    const action = rest[0], found = obs.vaults();
    const pick = opt('--vaults') ? opt('--vaults').split(',').map((x) => x.trim()) : null;
    const targets = found.filter((v) => !pick || pick.includes(v.path) || pick.includes(v.name));
    if (!action) {
      if (!found.length) return out("No Obsidian vaults found. Open your vault in Obsidian once, or point devmon at it with /devmon new folder <path>.");
      out('Obsidian vaults:');
      for (const v of found) { const p = obs.pluginStatus(v.path); out(`  ${v.name.padEnd(20)} ${!p.version ? 'plugin not installed' : !p.enabled ? 'plugin switched off' : p.reporting ? `plugin ${p.version}, running` : `plugin ${p.version} installed, restart Obsidian to start it`}  (${v.path})`); }
      return;
    }
    if (!['install', 'uninstall'].includes(action)) fail('Use /devmon obsidian, /devmon obsidian install or /devmon obsidian uninstall.');
    if (!targets.length) fail(found.length ? `No vault matches ${pick.join(', ')}.` : 'No Obsidian vaults found. Open your vault in Obsidian once, then try again.', 2);
    if (flag('--plan')) {
      out(`devmon obsidian ${action} will, for ${targets.length === 1 ? 'this vault' : 'these vaults'}:`);
      for (const v of targets) out(`  ${v.name}: ${action === 'install' ? 'copy the devmon plugin into .obsidian/plugins/devmon and switch it on' : 'remove .obsidian/plugins/devmon and switch it off'}  (${v.path})`);
      if (action === 'install') out('Then restart Obsidian once so it loads the plugin. It reports counts only (notes created, edited, deleted; words and links added), never content.');
      return;
    }
    if (!flag('--apply')) fail(`Use obsidian ${action} --plan first, then --apply.`);
    for (const v of targets) {
      try { action === 'install' ? obs.installPlugin(v.path) : obs.uninstallPlugin(v.path); out(`✓ ${v.name}: plugin ${action === 'install' ? 'installed and switched on' : 'removed'}`); }
      catch (e) { out(`✗ ${v.name}: ${e.message}`); }
    }
    if (action === 'install') {
      locked(() => { const st = loadState(); if (!st) return; let ch = false; for (const d of st.devmons) if (d.space.type === 'folder' && targets.some((v) => v.path === d.space.root) && !d.space.vault) { d.space.vault = true; ch = true; } if (ch) saveState(st); });
      out('Restart Obsidian (or Command Palette: "Reload app without saving") so it starts reporting.');
    }
  },

  pause() {
    if (existsSync(P.paused)) return out('devmon is already paused. /devmon resume starts tracking again.');
    writeFileSync(P.paused, new Date().toISOString());
    out('⏸ devmon is paused: nothing is recorded, and paused time never counts toward eggs, XP or streaks. /devmon resume starts it again.');
  },

  resume() {
    if (!existsSync(P.paused)) return out('devmon isn\'t paused.');
    const since = readFileSync(P.paused, 'utf8').trim(); rmSync(P.paused, { force: true });
    out(`▶ devmon is tracking again (it was paused ${ago(since).replace(' ago', '')}).`);
  },

  uninstall() {
    const purge = flag('--purge');
    if (flag('--plan')) { out('devmon uninstall will:'); inst.uninstallPlan(purge).forEach((x, i) => out(`  ${i + 1}. ${x}`)); return; }
    if (!flag('--apply')) fail('Use uninstall --plan first, then uninstall --apply [--purge].');
    inst.uninstall(purge).forEach(([k, m]) => out(`${mark[k]} ${m}`));
  },
};

// Interactive versions: the same commands, with the questions Claude would otherwise ask.
const terminal = {
  async setup() {
    if (!opt('--username')) {
      const i = await choose('How should devmon get your GitHub username?', ['Automatically (GitHub CLI)', 'I\'ll type it']);
      if (i === null) return out('Nothing changed.');
      let login = null;
      if (i === 0) { try { login = execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
        if (login && !(await confirm(`Use @${login}?`))) login = null; if (!login) out("Couldn't use the GitHub CLI, so type it instead."); }
      login ||= await ask('GitHub username: ');
      setOpt('--username', login.replace(/^https?:\/\/github\.com\//, '').replace(/\/.*$/, '')); setOpt('--source', login && i === 0 ? 'auto' : 'manual');
    }
    await planThenApply(commands.setup);
  },
  reset: () => planThenApply(commands.reset, 'Delete your devmons and start over?'),
  discard: () => planThenApply(commands.discard, 'Discard it for good?'),
  async obsidian() { if (['install', 'uninstall'].includes(rest[0])) await planThenApply(commands.obsidian); else commands.obsidian(); },
  async uninstall() {
    setFlag('--plan'); await commands.uninstall(); setFlag('--plan', false); out();
    if (!(await confirm('Remove devmon tracking?'))) return out('Nothing changed.');
    if (!flag('--yes') && await confirm('Also permanently delete all devmons, history and your saved GitHub token?')) {
      if ((await ask('This can\'t be undone. Type DELETE to confirm: ')) === 'DELETE') setFlag('--purge'); else out('Not deleting your devmons.');
    }
    setFlag('--apply'); await commands.uninstall();
  },
  async statusline() { if (['on', 'off'].includes(rest[0])) await planThenApply(commands.statusline); else commands.statusline(); },
  async ide() {
    if (!['install', 'uninstall'].includes(rest[0])) return commands.ide();
    if (!opt('--targets')) {
      const status = ide.targetsStatus().filter((t) => rest[0] === 'install' || t.version);
      if (status.length > 1) {
        status.forEach((t, i) => out(`  ${i + 1}. ${t.label}`));
        const pick = await ask(`${rest[0] === 'install' ? 'Install into' : 'Remove from'} which? (Enter for all, or numbers like 1,3) `);
        if (pick) setOpt('--targets', pick.split(',').map((n) => status[Number(n.trim()) - 1]?.id).filter(Boolean).join(','));
      }
    }
    await planThenApply(commands.ide);
  },
  async new() {
    if (rest.length) return commands.new();
    const st = loadState(); if (!st) return commands.new();
    const avail = spaces.listFromHere().filter((sp) => !st.devmons.some((d) => d.space.key === sp.key && !d.stashed) && !spaces.unreachable(sp));
    if (!avail.length) { out('No space here can get an egg right now. Run devmon spaces to see why.'); return; }
    const i = await choose('Create an egg for which space?', avail.map((sp) => `${sp.label} (${sp.type})`));
    if (i === null) return out('Nothing changed.');
    rest = [avail[i].key === spaces.here().key ? 'here' : avail[i].label];
    commands.new();
  },
};

commands.help = commands.list; // the name most people try first
if (!commands[cmd]) fail(`Unknown command "${cmd}". Run devmon help to see every command.`);
try { await (interactive && terminal[cmd] ? terminal[cmd]() : commands[cmd]()); }
finally { rl?.close(); }
