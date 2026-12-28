// Builds the editor extension as a .vsix (a zip) with no external tools, and installs it with the editors' own CLIs.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { OS, P, HOME, SKILL_DIR, DATA_DIR, NODE } from './paths.mjs';
import { readJSON } from './store.mjs';

export const EXT_ID = 'devmon-local.devmon';
const LOCAL = process.env.LOCALAPPDATA || '';
export const EDITORS = {
  code: { label: 'VS Code', defaultExt: join(HOME, '.vscode', 'extensions'),
          bins: ['code', '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', join(LOCAL, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd')] },
  cursor: { label: 'Cursor', defaultExt: join(HOME, '.cursor', 'extensions'),
            bins: ['cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor', join(LOCAL, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd')] },
};
const isCmd = (b) => /\.cmd$/i.test(b);
const run = (bin, args, timeout = 60000) => execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, shell: isCmd(bin) }).trim();

function onPath(cmd) {
  try { return execFileSync(OS === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim() || null; } catch { return null; }
}
export function findEditor(id) {
  for (const b of EDITORS[id].bins) { const p = b.includes('/') || b.includes('\\') ? (existsSync(b) ? b : null) : onPath(b); if (p) return p; }
  return null;
}
// ---------- targets: an editor plus the folders it runs with ----------
// Editors can be launched with --user-data-dir / --extensions-dir; the extension has to go where that instance looks.
const expand = (p) => (p ? resolve(p.replace(/^~(?=$|[\/\\])/, HOME)) : null);
const tilde = (p) => (p && p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
// A target is identified by its extensions folder: that's where the extension has to be for that instance to load it.
export function makeTarget(editor, userDataDir = null, extensionsDir = null) {
  const ud = expand(userDataDir), extDir = expand(extensionsDir) || EDITORS[editor].defaultExt;
  const custom = extDir !== EDITORS[editor].defaultExt;
  return { editor, userDataDir: ud, extensionsDir: custom ? extDir : null, extDir, id: custom ? `${editor}@${extDir}` : editor,
           label: custom ? `${EDITORS[editor].label} (${tilde(ud || extDir)})` : EDITORS[editor].label };
}
const flagValue = (args, name) => { const m = new RegExp(`--${name}(?:=|\\s+)(.+?)(?=\\s+--|$)`).exec(args); return m ? m[1].trim().replace(/^["']|["']$/g, '') : null; };

// Pure: turns a process listing (one command line per line) into the editor instances running, with their folders.
export function parseProcesses(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim() || /--type=|Helper/.test(line) || /Resources[\/\\]app[\/\\]bin[\/\\]/.test(line)) continue; // main processes only
    const editor = /Cursor\.app\/Contents\/MacOS\/|[\/\\]cursor(\.exe)?(\s|$)|\bCursor\.exe\b/i.test(line) ? 'cursor'
      : /Visual Studio Code\.app\/Contents\/MacOS\/|[\/\\]code[\/\\]code(\s|$)|\bCode\.exe\b/i.test(line) ? 'code' : null;
    if (!editor) continue;
    const t = makeTarget(editor, flagValue(line, 'user-data-dir'), flagValue(line, 'extensions-dir'));
    out.set(t.id, t);
  }
  return [...out.values()];
}
export function runningTargets() {
  try {
    const text = OS === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(Code|Cursor)\\.exe$' } | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 << 20 });
    return parseProcesses(text);
  } catch { return []; }
}

const cliArgs = (t, args) => [...(t.userDataDir ? ['--user-data-dir', t.userDataDir] : []), ...(t.extensionsDir ? ['--extensions-dir', t.extensionsDir] : []), ...args];
export function installedVersion(t) {
  const bin = findEditor(t.editor); if (!bin) return null;
  try { const line = run(bin, cliArgs(t, ['--list-extensions', '--show-versions'])).split(/\r?\n/).find((l) => l.toLowerCase().startsWith(`${EXT_ID}@`)); return line ? line.split('@')[1] : null; }
  catch { return null; }
}
// What the extension reported when it last started in each extensions folder (see extension.js "check-in").
export function seen() {
  const dir = join(P.ide, 'seen'), out = {};
  try { for (const f of readdirSync(dir)) { const r = readJSON(join(dir, f)); if (r?.extensionsDir) out[resolve(r.extensionsDir)] = r; } } catch {}
  return out;
}
export const savedTargets = () => {
  const rec = readJSON(P.install, {})?.ide ?? {};
  return [...(rec.targets ?? []).map((t) => makeTarget(t.editor, t.userDataDir, t.extensionsDir)), ...(rec.editors ?? []).map((e) => makeTarget(e))];
};
// Every place the extension could or should live: defaults for installed editors, running custom setups, past installs.
export function discoverTargets(extra = [], running = runningTargets()) {
  const all = new Map();
  for (const id of Object.keys(EDITORS)) if (findEditor(id)) all.set(id, makeTarget(id));
  for (const t of [...running, ...savedTargets(), ...extra]) all.set(t.id, t);
  return [...all.values()].filter((t) => findEditor(t.editor));
}
// Per target: installed version, whether that instance is running, and whether the extension checked in from there.
export function targetsStatus(extra = []) {
  const running = runningTargets(), live = new Set(running.map((t) => t.id)), checkins = seen();
  return discoverTargets(extra, running).map((t) => {
    const version = installedVersion(t), c = checkins[t.extDir] ?? null;
    return { ...t, version, running: live.has(t.id), checkin: c, loaded: !!c && !!version && c.version === version };
  });
}
export function editorsStatus() {
  return Object.entries(EDITORS).map(([id, e]) => ({ id, label: e.label, bin: findEditor(id) }));
}

// ---------- zip (.vsix) ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // fixed date keeps builds reproducible
export function zip(files) { // [{ name, data: Buffer }]
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8'), comp = deflateRawSync(data), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(0, 12); cen.writeUInt16LE(DOS_DATE, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cenBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A .vsix from its package.json and files. Also used by the repo's build.
export function packVsix(pkg, files) {
  const manifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}" />
    <DisplayName>${xml(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${xml(pkg.description)}</Description>
    <Tags></Tags>
    <Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" /></Assets>
</PackageManifest>
`;
  const types = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".mjs" ContentType="application/javascript"/><Default Extension=".css" ContentType="text/css"/><Default Extension=".svg" ContentType="image/svg+xml"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`;
  return zip([{ name: '[Content_Types].xml', data: Buffer.from(types) }, { name: 'extension.vsixmanifest', data: Buffer.from(manifest) }, ...files]);
}

export function buildVsix() {
  const extDir = join(SKILL_DIR, 'extension');
  const pkg = JSON.parse(readFileSync(join(extDir, 'package.json'), 'utf8'));
  const [maj, min] = pkg.version.split('.');
  pkg.version = `${maj}.${min}.${Math.floor(Date.now() / 60000)}`; // every build is newer, so reinstalling updates
  const files = [
    { name: 'extension/package.json', data: Buffer.from(JSON.stringify(pkg, null, 2)) },
    { name: 'extension/extension.js', data: readFileSync(join(extDir, 'extension.js')) },
    { name: 'extension/config.json', data: Buffer.from(JSON.stringify({ skillDir: SKILL_DIR, dataDir: DATA_DIR, node: NODE }, null, 2)) },
    { name: 'extension/media/art.mjs', data: readFileSync(join(SKILL_DIR, 'scripts', 'lib', 'art.mjs')) }, // one source for the art
    ...readdirSync(join(extDir, 'media')).map((f) => ({ name: `extension/media/${f}`, data: readFileSync(join(extDir, 'media', f)) })),
  ];
  mkdirSync(P.ide, { recursive: true });
  const out = join(P.ide, `devmon-${pkg.version}.vsix`);
  writeFileSync(out, packVsix(pkg, files));
  return { path: out, version: pkg.version };
}

export function install(t, vsix) { run(findEditor(t.editor), cliArgs(t, ['--install-extension', vsix, '--force']), 120000); return installedVersion(t); }
export function uninstall(t) {
  const bin = findEditor(t.editor); if (!bin) return false;
  try { run(bin, cliArgs(t, ['--uninstall-extension', EXT_ID]), 60000); return true; }
  catch (e) { if (/not installed/i.test(String(e.stderr || e.message))) return true; throw e; }
}
