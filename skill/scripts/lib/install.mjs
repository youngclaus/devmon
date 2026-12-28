// Everything setup changes outside ~/.devmon, as plan -> apply -> uninstall. install.json records what was done.
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, renameSync, chmodSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { OS, P, NODE, SKILL_DIR, DATA_DIR, shPath } from './paths.mjs';
import { readJSON, writeJSON } from './store.mjs';
import * as ide from './ide.mjs';
import { findClaude } from './design.mjs';
import * as obs from './obsidian.mjs';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const tryRun = (cmd, args) => { try { return run(cmd, args); } catch { return null; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); // setup is synchronous
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// Client-side hooks git can run. Each wrapper chains to whatever ran before devmon, so Husky and friends keep working.
const GIT_HOOKS = ['applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg',
  'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'pre-auto-gc', 'post-rewrite'];
const CLAUDE_EVENTS = [['SessionStart'], ['SessionEnd'], ['UserPromptSubmit'], ['Stop'], ['PostToolUse', 'Edit|Write|MultiEdit|NotebookEdit']];
const claudeCommand = () => `"${shPath(NODE)}" "${shPath(P.script('hooks', 'claude-event.mjs'))}"`;
const isOurs = (h) => typeof h?.command === 'string' && h.command.includes('claude-event.mjs');

export const globalHooksPath = () => tryRun('git', ['config', '--global', '--get', 'core.hooksPath']);

function wrapper(prev) {
  return `#!/bin/sh
# devmon git hook wrapper. Managed by /devmon setup, removed by /devmon uninstall.
hook="$(basename "$0")"
if [ "$hook" = "post-commit" ] && [ -z "$DEVMON_DISABLE" ]; then
  "${shPath(NODE)}" "${shPath(P.script('hooks', 'git-event.mjs'))}" </dev/null >/dev/null 2>&1 || true
fi
prev="${prev ? shPath(prev) : ''}"
if [ -n "$prev" ]; then target="$prev/$hook"
else common="$(git rev-parse --git-common-dir 2>/dev/null)" || exit 0; target="$common/hooks/$hook"; fi
if [ -f "$target" ] && [ -x "$target" ]; then exec "$target" "$@"; fi
exit 0
`;
}

// ---------- the `devmon` command (~/.local/bin, no sudo) ----------
const SHIM_MARK = 'devmon command. Managed by /devmon setup';
const shimText = () => OS === 'win32'
  ? `@echo off\r\nrem ${SHIM_MARK}, removed by /devmon uninstall.\r\n"${NODE}" "${P.script('devmon.mjs')}" %*\r\n`
  : `#!/bin/sh\n# ${SHIM_MARK}, removed by /devmon uninstall.\nexec "${NODE}" "${P.script('devmon.mjs')}" "$@"\n`;
const shimOurs = () => { try { return readFileSync(P.shim, 'utf8').includes(SHIM_MARK); } catch { return false; } };
export const shimState = () => (!existsSync(P.shim) ? 'missing' : shimOurs() ? 'ours' : 'other');
export const binOnPath = () => (process.env.PATH || '').split(OS === 'win32' ? ';' : ':').some((d) => d.replace(/[\\/]+$/, '') === P.binDir);
export function pathHint() { // the one line to add, for the user's own shell; devmon never edits shell files
  const sh = (process.env.SHELL || '').split('/').pop();
  if (OS === 'win32') return `Add ${P.binDir} to your user PATH (System settings > Environment Variables)`;
  if (sh === 'fish') return 'fish_add_path ~/.local/bin';
  const rc = sh === 'bash' ? (OS === 'darwin' ? '~/.bash_profile' : '~/.bashrc') : '~/.zshrc';
  return `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${rc}   (then open a new terminal)`;
}

// ---------- background agent, per OS ----------
const AGENT = {
  darwin: {
    describe: () => `Background agent: ${P.macPlist} (launchd, always on; restarts if it stops)`,
    install() {
      mkdirSync(join(P.macPlist, '..'), { recursive: true });
      writeFileSync(P.macPlist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.devmon.agent</string>
  <key>ProgramArguments</key><array><string>${NODE}</string><string>${P.script('agent.mjs')}</string><string>--daemon</string></array>
  <key>KeepAlive</key><true/>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>${join(P.logs, 'agent.log')}</string>
</dict></plist>
`);
      const uid = run('id', ['-u']), svc = `gui/${uid}/dev.devmon.agent`;
      // bootout returns before the old agent has stopped; bootstrapping too soon fails ("Bootstrap failed: 5 ... try as
      // root"). Wait until it's really gone, then load, retrying briefly while launchd settles.
      if (tryRun('launchctl', ['bootout', svc]) !== null) for (let i = 0; i < 20 && tryRun('launchctl', ['print', svc]) !== null; i++) sleep(500);
      for (let i = 0; ; i++) {
        try { run('launchctl', ['bootstrap', `gui/${uid}`, P.macPlist]); break; }
        catch (e) { if (i >= 4) throw e; sleep(1000); }
      }
    },
    uninstall() { tryRun('launchctl', ['bootout', `gui/${run('id', ['-u'])}/dev.devmon.agent`]); rmSync(P.macPlist, { force: true }); },
    installed: () => existsSync(P.macPlist) && tryRun('launchctl', ['print', `gui/${run('id', ['-u'])}/dev.devmon.agent`]) !== null,
  },
  linux: {
    describe: () => `Background agent: ${P.linuxUnitDir}/devmon-agent.service (systemd user service, always on)`,
    install() {
      if (!tryRun('systemctl', ['--user', '--version'])) throw new Error('systemd user services are not available on this machine');
      mkdirSync(P.linuxUnitDir, { recursive: true });
      tryRun('systemctl', ['--user', 'disable', '--now', 'devmon-agent.timer']); // older installs ran on a timer
      rmSync(join(P.linuxUnitDir, 'devmon-agent.timer'), { force: true });
      writeFileSync(join(P.linuxUnitDir, 'devmon-agent.service'), `[Unit]\nDescription=devmon activity agent\n\n[Service]\nType=simple\nExecStart="${NODE}" "${P.script('agent.mjs')}" --daemon\nRestart=always\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n`);
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', 'devmon-agent.service']);
      run('systemctl', ['--user', 'restart', 'devmon-agent.service']);
    },
    uninstall() {
      for (const u of ['devmon-agent.service', 'devmon-agent.timer']) tryRun('systemctl', ['--user', 'disable', '--now', u]);
      for (const f of ['devmon-agent.service', 'devmon-agent.timer']) rmSync(join(P.linuxUnitDir, f), { force: true });
      tryRun('systemctl', ['--user', 'daemon-reload']);
    },
    installed: () => tryRun('systemctl', ['--user', 'is-active', 'devmon-agent.service']) === 'active',
  },
  win32: {
    describe: () => `Background agent: Task Scheduler task "devmon-agent" (starts at login, always on, hidden window via ${P.winLauncher})`,
    install() {
      writeFileSync(P.winLauncher, `CreateObject("WScript.Shell").Run """${NODE}"" ""${P.script('agent.mjs')}"" --daemon", 0, False\r\n`);
      run('schtasks', ['/Create', '/F', '/TN', 'devmon-agent', '/SC', 'ONLOGON', '/TR', `wscript.exe "${P.winLauncher}"`]);
      tryRun('schtasks', ['/Run', '/TN', 'devmon-agent']);
    },
    uninstall() { tryRun('schtasks', ['/Delete', '/F', '/TN', 'devmon-agent']); rmSync(P.winLauncher, { force: true }); },
    installed: () => tryRun('schtasks', ['/Query', '/TN', 'devmon-agent']) !== null,
  },
};
export const agent = AGENT[OS];
export const AGENTS = AGENT; // every OS, for tests

// ---------- plan ----------
export function plan() {
  const prev = globalHooksPath();
  const steps = [
    `Create data folder ${DATA_DIR} (state, event log, backups)`,
    prev === P.gitHooks ? 'Git: global hooks already point to devmon (no change)'
      : `Git: set global core.hooksPath to ${P.gitHooks}${prev ? ` (currently ${prev}; devmon will chain to it and restore it on uninstall)` : ' (each repo\'s own .git/hooks keep running through it)'}`,
    `Claude Code: add devmon hooks to ${P.claudeSettings} (${CLAUDE_EVENTS.map((e) => e[0]).join(', ')}); a backup is saved first`,
    agent ? agent.describe() : `Background agent: not supported on ${OS}`,
  ];
  const vaultsToDo = obs.vaults().filter((v) => { const p = obs.pluginStatus(v.path); return !p.version || !p.enabled || p.version !== p.latest; });
  if (vaultsToDo.length) steps.push(`Install devmon's Obsidian plugin into ${vaultsToDo.map((v) => v.name).join(', ')} (it reports note activity, counts only; restart Obsidian afterwards)`);
  steps.push(shimState() === 'other' ? `The devmon command: ${P.shim} already exists and isn't devmon's, so it's left alone`
    : `Install the devmon command at ${P.shim}, so \`devmon\` works in any terminal${binOnPath() ? '' : ' (that folder isn\'t on your PATH yet; setup will show the line to add)'}`);
  steps.push(`Record where the claude command is (${findClaude() ?? 'not found yet'}), so the background agent can design creatures`);
  if (existsSync(P.skillEnv) && !existsSync(P.env)) steps.push(`Move ${P.skillEnv} to ${P.env} (keeps your token out of the skill folder)`);
  return steps;
}

// ---------- apply ----------
export function apply() {
  const results = [];
  const record = readJSON(P.install, { createdAt: new Date().toISOString(), os: OS });
  for (const d of [DATA_DIR, P.events, P.logs, P.backups, P.gitHooks]) mkdirSync(d, { recursive: true });
  results.push(['ok', `Data folder ${DATA_DIR}`]);

  // Claude settings first: if the file is broken we stop before touching anything else.
  let settings = {};
  if (existsSync(P.claudeSettings)) {
    try { settings = JSON.parse(readFileSync(P.claudeSettings, 'utf8')); }
    catch { throw new Error(`${P.claudeSettings} is not valid JSON; fix it and run setup again (nothing else was changed)`); }
    const backup = join(P.backups, `claude-settings.${stamp()}.json`);
    copyFileSync(P.claudeSettings, backup);
    record.claudeSettingsBackup = backup;
  }
  settings.hooks ??= {};
  for (const [event, matcher] of CLAUDE_EVENTS) {
    const groups = (settings.hooks[event] ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
    groups.push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: claudeCommand(), timeout: 5 }] });
    settings.hooks[event] = groups;
  }
  writeJSON(P.claudeSettings, settings);
  results.push(['ok', `Claude Code hooks added (${CLAUDE_EVENTS.length} events)`]);

  const prev = globalHooksPath();
  if (prev !== P.gitHooks) record.prevGlobalHooksPath = prev; // null means "unset"
  for (const h of GIT_HOOKS) { const f = join(P.gitHooks, h); writeFileSync(f, wrapper(record.prevGlobalHooksPath)); chmodSync(f, 0o755); }
  run('git', ['config', '--global', 'core.hooksPath', P.gitHooks]);
  results.push(['ok', `Git global hooks -> ${P.gitHooks}`]);

  try { if (!agent) throw new Error(`not supported on ${OS}`); agent.install(); record.agent = OS; results.push(['ok', 'Background agent running']); }
  catch (e) { results.push(['warn', `Background agent not installed: ${String(e.stderr || e.message).trim().split('\n').pop()}`]); }

  if (existsSync(P.skillEnv) && !existsSync(P.env)) { renameSync(P.skillEnv, P.env); results.push(['ok', `Token file moved to ${P.env}`]); }

  for (const v of obs.vaults()) {
    const p = obs.pluginStatus(v.path);
    if (p.version && p.enabled && p.version === p.latest) continue;
    try { obs.installPlugin(v.path); results.push(['ok', `Obsidian plugin installed in ${v.name}; restart Obsidian to start it`]); }
    catch (e) { results.push(['warn', `Obsidian plugin for ${v.name}: ${e.message}`]); }
  }
  if (shimState() === 'other') results.push(['warn', `${P.shim} already exists and isn't devmon's; left it alone (run devmon via Claude Code instead)`]);
  else {
    mkdirSync(P.binDir, { recursive: true });
    writeFileSync(P.shim, shimText()); if (OS !== 'win32') chmodSync(P.shim, 0o755);
    results.push(['ok', `devmon command: ${P.shim}`]);
    if (!binOnPath()) results.push(['warn', `${P.binDir} isn't on your PATH. Add it with:\n    ${pathHint()}`]);
  }
  const claude = findClaude();
  if (claude) { record.claudePath = claude; results.push(['ok', `claude command: ${claude}`]); }
  else results.push(['warn', "Couldn't find the claude command; creatures can't be designed until it's found (run setup from Claude Code)"]);
  record.updatedAt = new Date().toISOString();
  writeJSON(P.install, record);
  return results;
}

// ---------- uninstall ----------
export function uninstallPlan(purge) {
  const rec = readJSON(P.install, {});
  return [
    `Git: ${rec.prevGlobalHooksPath ? `restore global core.hooksPath to ${rec.prevGlobalHooksPath}` : 'remove the global core.hooksPath setting'}`,
    `Claude Code: remove devmon hooks from ${P.claudeSettings} (other hooks untouched)${(() => { try { return statuslineStatus().on; } catch { return false; } })() ? (rec.prevStatusLine ? '; restore your previous status line' : '; remove the devmon status line') : ''}`,
    'Background agent: stop and remove',
    ...(shimState() === 'ours' ? [`Remove the devmon command (${P.shim})`] : []),
    ...obs.vaults().filter((v) => obs.pluginStatus(v.path).version).map((v) => `Remove devmon's Obsidian plugin from ${v.name}`),
    ...(ide.savedTargets().length ? [`Editor extension: remove it from ${ide.savedTargets().map((t) => t.label).join(', ')}`] : []),
    purge ? `DELETE ${DATA_DIR} permanently (all devmons, eggs, history and your saved GitHub token)` : `Keep ${DATA_DIR} (devmons and history stay; setup can pick them up again)`,
  ];
}

export function uninstall(purge) {
  const rec = readJSON(P.install, {});
  const results = [];
  if (globalHooksPath() === P.gitHooks) {
    if (rec.prevGlobalHooksPath) run('git', ['config', '--global', 'core.hooksPath', rec.prevGlobalHooksPath]);
    else tryRun('git', ['config', '--global', '--unset', 'core.hooksPath']);
  }
  rmSync(P.gitHooks, { recursive: true, force: true });
  results.push(['ok', 'Git hooks removed']);

  if (existsSync(P.claudeSettings)) {
    try {
      const s = JSON.parse(readFileSync(P.claudeSettings, 'utf8'));
      for (const ev of Object.keys(s.hooks ?? {})) {
        s.hooks[ev] = s.hooks[ev].map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
        if (!s.hooks[ev].length) delete s.hooks[ev];
      }
      if (!Object.keys(s.hooks ?? {}).length) delete s.hooks;
      if (isOurLine(s.statusLine)) { if (rec.prevStatusLine) s.statusLine = rec.prevStatusLine; else delete s.statusLine; }
      writeJSON(P.claudeSettings, s);
      results.push(['ok', 'Claude Code hooks removed']);
    } catch { results.push(['warn', `Could not edit ${P.claudeSettings}; remove the devmon hook entries by hand`]); }
  }
  try { agent?.uninstall(); results.push(['ok', 'Background agent removed']); } catch (e) { results.push(['warn', `Agent: ${e.message}`]); }
  if (shimState() === 'ours') { rmSync(P.shim, { force: true }); results.push(['ok', 'devmon command removed']); }
  for (const v of obs.vaults()) if (obs.pluginStatus(v.path).version) { try { obs.uninstallPlugin(v.path); results.push(['ok', `Obsidian plugin removed from ${v.name}`]); } catch {} }
  for (const t of ide.savedTargets()) {
    try { ide.uninstall(t); results.push(['ok', `Extension removed from ${t.label}`]); }
    catch (e) { results.push(['warn', `Couldn't remove the extension from ${t.label}; remove "devmon" in its Extensions view`]); }
  }

  if (purge) { rmSync(DATA_DIR, { recursive: true, force: true }); results.push(['ok', `Deleted ${DATA_DIR}`]); }
  else { rmSync(P.install, { force: true }); results.push(['ok', `Kept ${DATA_DIR}`]); }
  return results;
}

// ---------- Claude Code status line ----------
const statusCommand = () => `"${shPath(NODE)}" "${shPath(P.script('statusline.mjs'))}"`;
const isOurLine = (sl) => typeof sl?.command === 'string' && sl.command.includes('statusline.mjs');
const readSettings = () => {
  if (!existsSync(P.claudeSettings)) return {};
  try { return JSON.parse(readFileSync(P.claudeSettings, 'utf8')); }
  catch { throw new Error(`${P.claudeSettings} is not valid JSON; fix it and try again (nothing was changed)`); }
};
export function statuslineStatus() {
  const s = readSettings(), rec = readJSON(P.install, {});
  return { on: isOurLine(s.statusLine), other: !isOurLine(s.statusLine) && s.statusLine ? s.statusLine : null, kept: rec.prevStatusLine ?? null };
}
export function statuslinePlan(on) {
  const st = statuslineStatus();
  if (on) {
    if (st.on) return ['The devmon status line is already on (no change)'];
    return [`Claude Code: set the status line in ${P.claudeSettings} to devmon's; a backup is saved first`,
      st.other ? `Your current status line (${st.other.command ?? st.other.type}) stays: devmon adds its part after it` : 'You have no status line now, so it will show devmon only'];
  }
  if (!st.on) return ['The devmon status line is already off (no change)'];
  return [st.kept ? `Claude Code: restore your previous status line (${st.kept.command ?? st.kept.type})` : `Claude Code: remove the status line from ${P.claudeSettings}`];
}
export function statuslineSet(on) {
  const s = readSettings(), rec = readJSON(P.install, {});
  if (on === isOurLine(s.statusLine)) return [['ok', `Status line already ${on ? 'on' : 'off'}`]];
  if (existsSync(P.claudeSettings)) { mkdirSync(P.backups, { recursive: true }); copyFileSync(P.claudeSettings, join(P.backups, `claude-settings.${stamp()}.json`)); }
  if (on) {
    if (s.statusLine) rec.prevStatusLine = s.statusLine;
    s.statusLine = { type: 'command', command: statusCommand(), padding: 0 };
  } else {
    if (rec.prevStatusLine) s.statusLine = rec.prevStatusLine; else delete s.statusLine;
    delete rec.prevStatusLine;
  }
  writeJSON(P.claudeSettings, s);
  if (existsSync(P.install)) writeJSON(P.install, rec);
  return [['ok', on ? 'Status line on (restart Claude Code if it doesn\'t appear)' : rec.prevStatusLine === undefined && s.statusLine ? 'Status line off; your previous one is back' : 'Status line off']];
}

// ---------- checks used by doctor ----------
export function claudeHooksInstalled() {
  const s = readJSON(P.claudeSettings, {});
  return CLAUDE_EVENTS.filter(([ev]) => (s.hooks?.[ev] ?? []).some((g) => (g.hooks ?? []).some(isOurs))).length;
}
export const CLAUDE_EVENT_COUNT = CLAUDE_EVENTS.length;
export const gitWrappersOk = () => existsSync(P.gitHooks) && GIT_HOOKS.every((h) => existsSync(join(P.gitHooks, h)));
export const localHooksPath = (cwd) => tryRun('git', ['-C', cwd, 'config', '--local', '--get', 'core.hooksPath']);
export const inGitRepo = (cwd) => tryRun('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
export { SKILL_DIR };
