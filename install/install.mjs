// Installs or updates devmon in every Cursor (now called Grok Build) / VS Code setup on this computer (macOS, Windows,
// Linux, or Windows from inside WSL), using the editors' own install command.
// - Any devmon file (Name.devmon.json) beside this folder or in Downloads is added. Your other devmons stay.
// - If the /devmon skill is here, its files are updated too. Files someone changed are never overwritten.
// Devmons and their progress live in ~/.devmon and are never removed.
//   node install.mjs Name.devmon.json   adds that file instead of looking for some
//   node install.mjs --skill            also installs the /devmon skill for Claude Code: eggs that hatch where you work
//   node install.mjs --dry-run          only lists what it would do
//   node install.mjs --only Cursor      just one editor ("Cursor", which also means Grok Build, or "VS Code")
//   node install.mjs --uninstall        takes the extension out (with the skill, use /devmon uninstall)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, copyFileSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir, platform } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url)), ID = 'devmon-local.devmon', FILE = readdirSync(HERE).find((f) => f.endsWith('.vsix'));
if (!FILE) { console.log('MISSING: there is no .vsix next to install.mjs. Unzip the whole folder first.'); process.exit(2); }
const win = platform() === 'win32', wsl = platform() === 'linux' && !!process.env.WSL_DISTRO_NAME, H = homedir();
const has = (f) => process.argv.includes(f), dry = has('--dry-run'), out = has('--uninstall'), only = has('--only') ? process.argv[process.argv.indexOf('--only') + 1]?.toLowerCase().replace('grok build', 'cursor') : null;
const text = (bin, args) => { try { return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 << 20, timeout: 30000 }).replace(/\r/g, ''); } catch { return ''; } };

// In WSL the editor is a Windows app, so everything goes through Windows, with a copy of the file it can read.
const toLinux = (p) => text('wslpath', ['-u', p]).trim();
const winEnv = (n) => { const v = text('cmd.exe', ['/d', '/c', `echo %${n}%`]).trim().split('\n').pop()?.trim(); return v && !v.includes('%') ? v : ''; };
let vsix = join(HERE, FILE), copied = null;
const readJSON = (f, fb = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fb; } };
const DATA = process.env.DEVMON_HOME || join(wsl ? toLinux(winEnv('USERPROFILE')) : H, '.devmon'); // the editor's side, where the extension keeps its data
// The /devmon skill, if this person has it. (Inside WSL the editor lives on the Windows side, so it gets the standalone one.)
const homes = [process.env.CLAUDE_CONFIG_DIR && join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'devmon'), join(H, '.claude', 'skills', 'devmon')].filter(Boolean);
const HAD = wsl ? null : homes.find((d) => existsSync(join(d, 'scripts', 'lib', 'ide.mjs')) && existsSync(join(d, 'extension', 'extension.js'))) || null;
if (has('--skill') && wsl) { console.log("NOT IN WSL: the /devmon skill can't reach an editor on the Windows side. Run this from Windows instead, or leave out --skill."); process.exit(2); }
if (HAD && out) { console.log('STOPPED, nothing was changed: you have the /devmon skill, so run /devmon uninstall in Claude Code. It takes out everything.'); process.exit(3); }
const SKILL = HAD || (has('--skill') && !out ? homes[0] : null);
// Devmon files to add: the ones named, or any beside this folder or in Downloads. An update from inside the editor never looks,
// so a devmon someone took out doesn't come back.
const { addFile, check } = createRequire(import.meta.url)('./skill/extension/media/gifts.js');
const isDevmon = (f) => /\.devmon( ?\(\d+\))?\.json$/i.test(f), listDir = (d) => { try { return readdirSync(d).filter(isDevmon).map((f) => join(d, f)); } catch { return []; } };
const named = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--only').map((f) => resolve(f));
const downloads = wsl ? join(toLinux(winEnv('USERPROFILE')) || '/nowhere', 'Downloads') : join(H, 'Downloads');
const creatures = out || has('--update') ? [] : named.length ? named : [...new Set([HERE, dirname(HERE), dirname(dirname(HERE)), downloads].flatMap(listDir))];
const local = win ? process.env.LOCALAPPDATA || '' : wsl ? winEnv('LOCALAPPDATA') : '', files = win ? process.env.ProgramFiles || 'C:\\Program Files' : 'C:\\Program Files';
const seen = (p) => (wsl ? existsSync(toLinux(p) || '/nowhere') : existsSync(p));
const run = (bin, args) => {
  const o = { encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] };
  if (win) return execFileSync(`"${bin}"`, args.map((a) => `"${a}"`), { ...o, shell: true }); // .cmd files need a shell
  if (wsl) return execFileSync('cmd.exe', ['/d', '/c', 'call', bin, ...args], { ...o, cwd: [toLinux('C:\\Windows'), '/mnt/c'].find((d) => d && existsSync(d)) || '/' }); // `call` keeps paths with spaces whole
  return execFileSync(bin, args, o);
};

// ---------- where the editors are ----------
const W = (base, ...p) => (base ? [base, ...p].join('\\') : null);
const mac = (app, cmd) => [`/Applications/${app}.app`, join(H, `Applications/${app}.app`)].map((a) => `${a}/Contents/Resources/app/bin/${cmd}`);
const places = win || wsl ? {
  Cursor: [W(local, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd'), W(files, 'cursor', 'resources', 'app', 'bin', 'cursor.cmd'), W(local, 'Programs', 'Grok Build', 'resources', 'app', 'bin', 'cursor.cmd'), W(files, 'Grok Build', 'resources', 'app', 'bin', 'cursor.cmd')],
  'VS Code': [W(local, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd'), W(files, 'Microsoft VS Code', 'bin', 'code.cmd')],
} : platform() === 'darwin' ? { Cursor: [...mac('Grok Build', 'cursor'), ...mac('Grok Build', 'grok-build'), ...mac('Cursor', 'cursor')], 'VS Code': mac('Visual Studio Code', 'code') } : {
  Cursor: ['/usr/share/cursor/bin/cursor', '/usr/share/cursor/resources/app/bin/cursor', '/opt/cursor/bin/cursor', '/opt/Cursor/resources/app/bin/cursor', '/usr/bin/cursor'],
  'VS Code': ['/usr/share/code/bin/code', '/usr/bin/code', '/snap/bin/code', '/opt/visual-studio-code/bin/code'],
};
const onPath = (cmd) => { // the command may be on the PATH instead
  if (wsl) return text('cmd.exe', ['/d', '/c', `where ${cmd}.cmd`]).trim().split('\n')[0] || null;
  const l = text(win ? 'where' : 'which', [win ? `${cmd}.cmd` : cmd]).trim().split('\n')[0]; return l || null;
};
// Running editors: finds AppImages and portable copies, and setups started with their own folders (those keep their own extensions).
const running = win || wsl
  ? text(wsl ? 'powershell.exe' : 'powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(Code|Cursor|Grok Build)\\.exe$' } | ForEach-Object { $_.CommandLine }"])
  : text('ps', ['-A', '-ww', '-o', 'args=']);
const procs = running.split('\n').filter((l) => l.trim() && !/--type=|Helper|crashpad/i.test(l)).map((line) => {
  // The line has to start with the editor's own program, and that program has to exist: a script that only mentions one doesn't count.
  const exe = /^"?((?:[A-Za-z]:\\|\/).*?[\\/](?:Cursor|cursor|Grok Build|Code|code|Electron)(?:\.exe)?)"?(?=\s|$)/.exec(line)?.[1]; if (!exe || !seen(exe)) return null;
  const name = /cursor|grok build/i.test(exe) ? 'Cursor' : /visual studio code|[\\/]code(\.exe)?$/i.test(exe) ? 'VS Code' : null; if (!name) return null;
  const flag = (n) => new RegExp(`--${n}(?:=|\\s+)"?(.+?)"?(?=\\s+--|\\s+[\\/"]|$)`).exec(line)?.[1].trim();
  const u = flag('user-data-dir'), x = flag('extensions-dir'), whole = (p) => (p && /^([A-Za-z]:\\|\/)/.test(p) ? p : null);
  return { name, exe, u: whole(u), x: whole(x) };
}).filter(Boolean);
const beside = (exe, name) => { if (platform() === 'darwin') return [`${exe.replace(/\/MacOS\/[^/]+$/, '')}/Resources/app/bin/${name === 'Cursor' ? 'cursor' : 'code'}`]; const c = name === 'Cursor' ? 'cursor' : 'code', d = exe.replace(/[\\/][^\\/]+$/, ''), s = win || wsl ? '\\' : '/', e = win || wsl ? '.cmd' : ''; return [`${d}${s}bin${s}${c}${e}`, `${d}${s}resources${s}app${s}bin${s}${c}${e}`]; };

const targets = [];
if (process.env.DEVMON_TEST_EDITOR) targets.push({ name: 'VS Code', label: 'VS Code', bin: process.env.DEVMON_TEST_EDITOR, args: [] }); // the tests' pretend editor, so they never touch a real one
else for (const [name, list] of Object.entries(places)) {
  const bin = [...list, ...procs.filter((p) => p.name === name).flatMap((p) => beside(p.exe, name))].find((p) => p && seen(p)) || onPath(name === 'Cursor' ? 'cursor' : 'code');
  if (!bin) continue; targets.push({ name, label: name, bin, args: [] });
  for (const p of procs) if (p.name === name && (p.u || p.x)) { const args = [...(p.u ? ['--user-data-dir', p.u] : []), ...(p.x ? ['--extensions-dir', p.x] : [])]; if (!targets.some((t) => t.name === name && t.args.join('|') === args.join('|'))) targets.push({ name, label: `${name} (${p.x || p.u})`, bin, args }); }
}
if (!wsl && !process.env.DEVMON_TEST_EDITOR) { // setups devmon already knows about, even if they're closed right now
  const known = [...(readJSON(join(DATA, 'install.json'), {})?.ide?.targets ?? [])];
  try { for (const f of readdirSync(join(DATA, 'ide', 'seen'))) { const c = readJSON(join(DATA, 'ide', 'seen', f)); if (c?.extensionsDir) known.push({ editor: c.app === 'cursor' ? 'cursor' : 'code', userDataDir: c.userDataDir, extensionsDir: c.extensionsDir }); } } catch {}
  for (const k of known) {
    const name = k.editor === 'cursor' ? 'Cursor' : 'VS Code', base = targets.find((t) => t.name === name); if (!base || !k.extensionsDir || !existsSync(k.extensionsDir)) continue;
    if (k.extensionsDir === join(H, name === 'Cursor' ? '.cursor' : '.vscode', 'extensions') || targets.some((t) => t.args.includes(k.extensionsDir))) continue;
    targets.push({ name, label: `${name} (${k.extensionsDir})`, bin: base.bin, args: [...(k.userDataDir ? ['--user-data-dir', k.userDataDir] : []), '--extensions-dir', k.extensionsDir] });
  }
}
const todo = targets.filter((t) => !only || t.name.toLowerCase() === only);
if (!todo.length) { console.log(`NOT FOUND: ${only ? `no ${only === 'cursor' ? 'Cursor / Grok Build' : 'VS Code'}` : 'no Cursor / Grok Build or VS Code'} here. If it's installed, open it and run this again, or use "Extensions: Install from VSIX..." inside it.`); process.exit(2); }

// ---------- devmon is already here: update the skill's own files, so its next "/devmon ide install" keeps all this ----------
const norm = (t) => t.replace(/\r/g, '').trimEnd(), sha = (t) => createHash('sha256').update(norm(t)).digest('hex').slice(0, 16);
const SRC = join(HERE, 'skill'), DONE = join(DATA, 'skill-files.json'), KNOWN = readJSON(join(HERE, 'known.json'), {}), LAST = readJSON(DONE, {});
const walk = (d, at = '') => readdirSync(join(d, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(d, join(at, e.name)) : [join(at, e.name).replace(/\\/g, '/')]));
const NEW = (f) => join(SRC, ...f.split('/'));
const stamp = new Date().toISOString().replace(/[:.]/g, '-'), backup = join(DATA, 'backups', `before-update-${stamp}`);
const keep = (from, name) => { const to = join(backup, name); mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); };
const kit = SKILL ? walk(SRC).map((f) => { const at = join(SKILL, ...f.split('/')), now = existsSync(at) ? sha(readFileSync(at, 'utf8')) : null, next = sha(readFileSync(NEW(f), 'utf8')); return { f, at, now, same: now === next, ok: now === next || !now || now === LAST[f] || !!KNOWN[f]?.includes(now) }; }) : [];
const edited = kit.filter((x) => !x.ok);

if (SKILL) {
  console.log(HAD ? `FOUND THE SKILL: ${SKILL}` : `${dry ? 'WOULD ADD' : 'ADDING'} THE SKILL: ${SKILL}`);
  if (edited.length && !out) { console.log(`STOPPED, nothing was changed: these devmon files have edits of their own, so replacing them would lose work: ${edited.map((x) => x.f).join(', ')}. See "If it says STOPPED" in INSTALL.md.`); process.exit(3); }
  if (dry && !out) console.log(`WOULD UPDATE: ${kit.filter((x) => !x.same).length} devmon files (backed up first)`);
}
let bad = 0;
if (SKILL && !dry) {
  for (const x of kit) if (!x.same) { if (x.now) keep(x.at, x.f); mkdirSync(dirname(x.at), { recursive: true }); copyFileSync(NEW(x.f), x.at); }
  mkdirSync(DATA, { recursive: true }); writeFileSync(DONE, JSON.stringify(Object.fromEntries(kit.map((x) => [x.f, sha(readFileSync(x.at, 'utf8'))])))); // so the next update can tell what was changed since
  vsix = (await import(pathToFileURL(join(SKILL, 'scripts', 'lib', 'ide.mjs')).href)).buildVsix().path; // devmon's own builder, with its own settings inside
}
const hasDevmon = () => { try { return readdirSync(join(DATA, 'gifts')).some((f) => f.endsWith('.creature')); } catch { return false; } };
const seenIds = new Set();
for (const f of creatures) { // same creature downloaded twice: the first one is enough
  try { const c = check(readJSON(f)); if (seenIds.has(c.id)) continue; seenIds.add(c.id); if (dry) { console.log(`WOULD ADD: ${c.name} (${f})`); continue; } const r = addFile(f, DATA); console.log(`${r.had ? 'ALREADY HERE' : 'ADDED'}: ${r.name}`); }
  catch (e) { console.log(`SKIPPED: ${f}: ${e.message}`); }
}
if (wsl && !dry && !out) { const t = winEnv('TEMP'); copied = join(toLinux(t), FILE); copyFileSync(vsix, copied); vsix = `${t}\\${FILE}`; }
const drop = out;
for (const t of todo) {
  const listed = () => run(t.bin, [...t.args, '--list-extensions']).toLowerCase().split(/\r?\n/);
  if (dry) { console.log(`WOULD ${out ? 'REMOVE FROM' : 'INSTALL INTO'}: ${t.label}`); continue; }
  try {
    run(t.bin, [...t.args, drop ? '--uninstall-extension' : '--install-extension', drop ? ID : vsix, ...(drop ? [] : ['--force'])]);
    if (listed().includes(ID) === drop) throw new Error('the editor did not confirm it');
    console.log(`${out ? 'REMOVED FROM' : 'INSTALLED'}: ${t.label}`);
  } catch (e) {
    if (out && /not installed/i.test(`${e.stderr}${e.stdout}`)) { console.log(`WASN'T IN: ${t.label}`); continue; }
    bad++; console.log(`FAILED: ${t.label}: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  }
}
if (copied) rmSync(copied, { force: true });
if (existsSync(backup)) console.log(`BACKUP: ${backup}`);
if (!dry && bad < todo.length) console.log(`\nNEXT: in every open editor window press ${platform() === 'darwin' ? 'Cmd' : 'Ctrl'}+Shift+P and run "Developer: Reload Window". Until then it keeps showing the old version.`);
if (!dry && !out && bad < todo.length) {
  if (SKILL && !HAD) console.log('THEN: start a new Claude Code session and run "/devmon setup" for your first egg. It shows every change and asks first.');
  else if (!SKILL && !wsl && !creatures.length && !hasDevmon()) console.log('NO DEVMON YET: run this again with --skill for an egg that hatches as you work, or add a devmon file.');
}
process.exit(bad ? 1 : 0);
