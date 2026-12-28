// devmon for VS Code and Cursor: sidebar panel, status bar, hatch notifications, theme reporting, and the
// typing/saving sensor for repo eggs. Local only. All writes to state.json go through the devmon CLI.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const CFG = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch { return {}; } })();
const DATA = process.env.DEVMON_HOME || CFG.dataDir || path.join(os.homedir(), '.devmon');
const STATE = path.join(DATA, 'state.json');
const SURFACES = path.join(DATA, 'surfaces.json');
const APP = /cursor/i.test(vscode.env.appName || '') ? 'cursor' : 'vscode';
const gifts = require('./media/gifts.js')(vscode, DATA, !!CFG.skillDir); // devmons added from a file; everyone else comes from state.json
const updates = require('./media/update.js')(vscode, DATA, CFG); // new versions from the repo's releases
// How the panel looks: the order you dragged your devmons into and the compact view. Shared by every editor window.
const LAYOUT = path.join(DATA, 'panel.json');
const layout = () => readJSON(LAYOUT) || {};
function setLayout(x) { try { fs.mkdirSync(DATA, { recursive: true }); writeJSON(LAYOUT, { ...layout(), ...x }); } catch {} refresh(); }
function allState() {
  const s = gifts.merge(readJSON(STATE)), order = layout().order || [];
  if (!s?.devmons || !order.length) return s;
  const at = (d) => { const i = Math.max(order.indexOf(d.id), order.indexOf(`gift-${d.file}`)); return i < 0 ? order.length : i; }; // new ones go last
  return { ...s, devmons: [...s.devmons].sort((a, b) => at(a) - at(b)) };
}
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} '\-]{0,19}$/u;

const readJSON = (f, fb = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
function writeJSON(f, data) { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n'); fs.renameSync(tmp, f); }
// What the typing sensor has seen since this window loaded; reported in the check-in so /devmon doctor can show it.
const sensor = { changes: 0, skipped: 0, recorded: 0, lastSkip: null, lastError: null, since: new Date().toISOString() };
function logEvent(e) { // same format as the CLI's event log: counts and paths only, never content
  if (!CFG.skillDir) return; // only the skill reads this log
  try {
    if (fs.existsSync(path.join(DATA, 'paused'))) return; // /devmon pause: nothing is recorded
    const dir = path.join(DATA, 'events'); fs.mkdirSync(dir, { recursive: true });
    const t = new Date();
    fs.appendFileSync(path.join(dir, `${t.toISOString().slice(0, 7)}.jsonl`), JSON.stringify({ t: t.toISOString(), ...e }) + '\n');
    if (e.src === 'editor') sensor.recorded++;
  } catch (err) { sensor.lastError = String(err?.message || err).slice(0, 200); }
}
const displayName = (d) => (d.status !== 'hatched' ? `Egg ${d.eggNumber}` : d.name || `Unnamed (Egg ${d.eggNumber})`);
const spaceLabel = (d) => (d.kind === 'starter' ? 'Starter' : d.space?.label || '');
let art = null;
const loadArt = async () => (art ??= await import(pathToFileURL(path.join(__dirname, 'media', 'art.mjs')).href));

// ---------- CLI bridge ----------
function cli(args, cwd) {
  return new Promise((resolve) => {
    if (!CFG.skillDir) return resolve({ ok: false, err: 'devmon extension is missing its config; run /devmon ide install again.' });
    const useNode = CFG.node && fs.existsSync(CFG.node);
    const bin = useNode ? CFG.node : process.execPath;
    const env = useNode ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    execFile(bin, [path.join(CFG.skillDir, 'scripts', 'devmon.mjs'), ...args, '--plain'], { env, timeout: 20000, cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(), maxBuffer: 8 << 20 },
      (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || '').trim() }));
  });
}

// ---------- creating devmons from the panel ----------
let offered = new Map(); // key -> option, from the last time the menu was opened
async function listOptions() {
  const dirs = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath).slice(0, 5);
  const got = await Promise.all((dirs.length ? dirs : [null]).map(async (dir) => {
    const r = await cli(['spaces', '--json', '--all'], dir); if (!r.ok) return { err: r.err };
    try { return { rows: JSON.parse(r.out).spaces.filter((s) => dir || s.arg !== 'here').map((s) => ({ ...s, cwd: dir })) }; } catch { return { err: 'Could not read the list.' }; }
  }));
  offered = new Map(); for (const g of got) for (const s of g.rows || []) if (!offered.has(s.key) || s.arg === 'here') offered.set(s.key, s);
  return offered.size ? { rows: [...offered.values()].map(({ key, label, group, has, why }) => ({ key, label, group, has, why })) } : { err: got[0]?.err || 'Nothing to show.' };
}
async function createFor(key) {
  const o = offered.get(key); if (!o || o.has || o.why) return { ok: false };
  const before = new Set((readJSON(STATE)?.devmons || []).map((d) => d.id)), r = await cli(['new', o.arg], o.cwd);
  if (!r.ok) { vscode.window.showWarningMessage(r.err || 'Could not create it.'); return { ok: false }; }
  const d = (readJSON(STATE)?.devmons || []).find((e) => !before.has(e.id)); refresh();
  if (d) vscode.window.showInformationMessage(`🥚 Egg ${d.eggNumber} is ready for ${o.label}. It hatches after 30 active minutes there.`, 'Undo').then(async (b) => {
    if (b !== 'Undo') return; const u = await cli(['discard', `Egg ${d.eggNumber}`, '--apply']);
    u.ok ? refresh() : vscode.window.showWarningMessage(u.err || 'Could not undo it.');
  });
  return { ok: true, id: d?.id };
}

// ---------- sensor: typing and saving only ----------
const pending = new Map();
let flushTimer = null;
const rootOf = (uri) => vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath || null;
const skip = (doc) => doc.uri.scheme !== 'file' || /[\\/](\.git|node_modules)[\\/]/.test(doc.uri.fsPath);
function onChange(e) {
  sensor.changes++;
  if (skip(e.document) || !e.contentChanges.length) { sensor.skipped++; sensor.lastSkip = e.document.uri.scheme === 'file' ? 'ignored folder or no change' : `not a file (${e.document.uri.scheme})`; return; }
  const file = e.document.uri.fsPath;
  const p = pending.get(file) || { uri: e.document.uri, added: 0, removed: 0, chars: 0, bulk: false };
  for (const c of e.contentChanges) {
    const nl = (c.text.match(/\n/g) || []).length;
    p.added += nl; p.removed += c.range.end.line - c.range.start.line; p.chars += c.text.length;
    if (c.text.length > 80 || nl > 2) p.bulk = true; // paste, AI completion, refactor
  }
  pending.set(file, p);
  flushTimer ??= setTimeout(flush, 5000);
}
function flush() {
  flushTimer = null;
  for (const [file, p] of pending)
    logEvent({ src: 'editor', kind: 'edit', app: APP, root: rootOf(p.uri), file, added: p.added, removed: p.removed, chars: p.chars, mode: p.bulk ? 'bulk' : 'typed' });
  pending.clear();
  if (Date.now() - lastReport > 30000) { lastReport = Date.now(); checkIn(); } // keep doctor's view of the sensor fresh
}
let lastReport = 0, extCtx = null;
function onSave(doc) { if (!skip(doc)) logEvent({ src: 'editor', kind: 'save', app: APP, root: rootOf(doc.uri), file: doc.uri.fsPath }); }

// ---------- theme reporting (captured into new eggs created from this editor) ----------
function stripJsonc(s) { // theme files allow comments and trailing commas
  let out = '', inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (inStr) { out += c; if (c === '\\') { out += n ?? ''; i++; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}
function themeColors(file, depth = 0) {
  let j; try { j = JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8'))); } catch { return {}; }
  const parent = typeof j.include === 'string' && depth < 4 ? themeColors(path.join(path.dirname(file), j.include), depth + 1) : {};
  return { ...parent, ...(j.colors || {}) };
}
const hex = (...vals) => { for (const v of vals) { const m = /^#([0-9a-f]{6})/i.exec(String(v || '').trim()); if (m) return `#${m[1].toLowerCase()}`; } return null; };
const themeKind = () => ([1, 4].includes(vscode.window.activeColorTheme.kind) ? 'light' : 'dark');
function themeFromFiles() {
  const name = vscode.workspace.getConfiguration('workbench').get('colorTheme');
  let colors = {};
  outer: for (const ext of vscode.extensions.all)
    for (const t of ext.packageJSON?.contributes?.themes ?? [])
      if (t.id === name || t.label === name) { colors = themeColors(path.join(ext.extensionPath, t.path)); break outer; }
  return { theme: name, kind: themeKind(), accent: hex(colors.focusBorder, colors['button.background'], colors['activityBarBadge.background'], colors['textLink.foreground']),
           background: hex(colors['editor.background']) };
}
function reportTheme(t, source) {
  if (!t.accent || !CFG.skillDir) return;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const all = readJSON(SURFACES, {}), cur = all[APP] || {};
    if (cur.accent === t.accent && cur.kind === t.kind && cur.theme === t.theme) return;
    all[APP] = { theme: t.theme, kind: t.kind, accent: t.accent, background: t.background || null, source, updatedAt: new Date().toISOString() };
    writeJSON(SURFACES, all);
  } catch {}
}

// ---------- naming and switching ----------
async function nameFlow(d) {
  const s = readJSON(STATE);
  const a = await loadArt();
  const suggestion = a.suggestName(d.seed, d.space?.element || 'Normal', (s?.devmons || []).map((x) => x.name));
  const name = await vscode.window.showInputBox({
    title: `Name Egg ${d.eggNumber} (${spaceLabel(d)})`, value: suggestion, prompt: 'Any name you like; change it later with /devmon rename.',
    validateInput: (v) => (NAME_RE.test(v.trim()) ? null : '1-20 characters: letters, numbers, spaces, hyphens, apostrophes'),
  });
  if (!name) return;
  const r = await cli(['rename', `Egg ${d.eggNumber}`, ...name.trim().split(/\s+/)]);
  r.ok ? vscode.window.showInformationMessage(`🐣 Egg ${d.eggNumber} is now ${name.trim()}.`) : vscode.window.showWarningMessage(r.err || 'Could not rename.');
}
async function pickUnnamed() {
  const list = (readJSON(STATE)?.devmons || []).filter((d) => d.status === 'hatched' && !d.name);
  if (!list.length) return vscode.window.showInformationMessage('No hatched devmons are waiting for a name.');
  const pick = list.length === 1 ? list[0] : (await vscode.window.showQuickPick(list.map((d) => ({ label: `Egg ${d.eggNumber}`, description: spaceLabel(d), d })), { title: 'Name which devmon?' }))?.d;
  if (pick) nameFlow(pick);
}
async function switchTo(id) {
  const s = readJSON(STATE);
  if (gifts.has(id)) { gifts.activate(id, s?.activeId); return refresh(); }
  const d = (s?.devmons || []).find((x) => x.id === id);
  if (!d) return;
  gifts.activate(null);
  if (d.id === s.activeId) return refresh();
  const r = await cli(['switch', `Egg ${d.eggNumber}`]);
  if (!r.ok) vscode.window.showWarningMessage(r.err || 'Could not switch.');
}

// The status bar's picker: every devmon, the active one checked. Pick one to make it active, a stashed one to swap it
// back, or open the panel.
async function pickDevmon() {
  const s = allState(), all = (s?.devmons || []).filter((d) => !d.retired);
  if (!all.length) return vscode.commands.executeCommand('devmon.open');
  const about = (d) => (d.status === 'egg' ? `egg · ${Math.min(d.minutes || 0, 30)}/30 active min` : d.status === 'hatching' ? 'hatching…'
    : `${(d.forms?.find((f) => f.stage === d.formShown) ?? d.creature)?.type ?? 'hatched'} · Lv.${d.level ?? 1}`);
  const items = all.filter((d) => !d.stashed).map((d) => ({ label: `${d.id === s.activeId ? '$(check)' : '$(blank)'} ${displayName(d)}`, description: spaceLabel(d), detail: about(d), d }));
  const stashed = all.filter((d) => d.stashed);
  if (stashed.length) items.push({ label: 'Stashed', kind: vscode.QuickPickItemKind.Separator },
    ...stashed.map((d) => ({ label: `$(archive) ${displayName(d)}`, description: spaceLabel(d), detail: `${about(d)} · pick to swap it back`, d, stashed: true })));
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(window) Open the devmon panel', open: true });
  const pick = await vscode.window.showQuickPick(items, { title: 'Your devmons', placeHolder: 'Pick a devmon to make it active', matchOnDescription: true });
  if (!pick) return;
  if (pick.open) return vscode.commands.executeCommand('devmon.open');
  if (pick.stashed) {
    const ok = await vscode.window.showWarningMessage(`Bring ${displayName(pick.d)} back into ${spaceLabel(pick.d)}? Whatever is there now goes into the stash.`, { modal: true }, 'Swap');
    if (ok !== 'Swap') return;
    const r = await cli(['swap', displayName(pick.d)]);
    return r.ok ? vscode.window.showInformationMessage(r.out.split('\n')[0].replace(/^✓ /, '')) : vscode.window.showWarningMessage(r.err || 'Could not swap.');
  }
  if (pick.d.id !== s.activeId) switchTo(pick.d.id);
}

// ---------- hatch notifications (one per hatch, even with several windows open) ----------
function claim(key) { try { fs.mkdirSync(path.join(DATA, 'notified'), { recursive: true }); fs.mkdirSync(path.join(DATA, 'notified', key)); return true; } catch { return false; } }
function notifyHatches(s) {
  for (const d of s?.devmons || []) {
    if (d.status === 'hatched' && d.creature && d.name) { // designed and named in the background
      if (!claim(`${d.file ? `gift-${d.file}` : d.id}-met`)) continue;
      if (d.gift || d.file) { vscode.window.showInformationMessage(s.devmons.length > 1 ? `🐣 ${d.name} joined your devmons.` : `🐣 ${d.name} hatched! It levels up while you work.`, 'Show').then((b) => b === 'Show' && vscode.commands.executeCommand('devmon.open')); continue; }
      const a = /^[aeiou]/i.test(d.creature.type) ? 'an' : 'a';
      vscode.window.showInformationMessage(`🐣 Egg ${d.eggNumber} hatched! Meet ${d.name}, ${a} ${d.creature.type}.`, 'Show')
        .then((b) => b === 'Show' && vscode.commands.executeCommand('devmon.open'));
      continue;
    }
    if (d.status !== 'hatched' || d.name || !d.hatchedAt) continue;
    if (!claim(`${d.id}-hatch`)) continue;
    vscode.window.showInformationMessage(`🐣 Egg ${d.eggNumber} hatched (${spaceLabel(d)})!`, 'Name it', 'Show').then((b) => {
      if (b === 'Name it') nameFlow(d);
      if (b === 'Show') vscode.commands.executeCommand('devmon.open');
    });
  }
}

// ---------- check-in: lets /devmon doctor see that this editor actually loaded the extension, and from where ----------
function checkIn(context = extCtx) {
  if (!CFG.skillDir) return;
  try {
    extCtx = context;
    const extensionsDir = path.dirname(context.extensionPath);
    // globalStorage lives at <user data dir>/User/globalStorage/<extension id>
    const userDataDir = context.globalStorageUri ? path.resolve(context.globalStorageUri.fsPath, '..', '..', '..') : null;
    const version = readJSON(path.join(__dirname, 'package.json'), {}).version;
    const dir = path.join(DATA, 'ide', 'seen'); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash('sha1').update(extensionsDir).digest('hex').slice(0, 12);
    writeJSON(path.join(dir, `${key}.json`), { app: APP, appName: vscode.env.appName, version, extensionsDir, userDataDir, at: new Date().toISOString(), sensor, dataDir: DATA });
  } catch {}
}

// ---------- level-ups (one notice per new level, the highest if several land at once) ----------
let lastLevels = null, lastStages = null;
function notifyEvolutions(s) { // one notice per evolution, never replayed on startup
  const now = Object.fromEntries((s?.devmons || []).filter((d) => d.status === 'hatched' && d.name).map((d) => [d.id, d.stage || 1]));
  if (lastStages) for (const d of s.devmons) {
    const was = lastStages[d.id], is = now[d.id];
    if (!was || !is || is <= was || !claim(`${d.id}-st${is}`)) continue;
    const type = d.forms?.find((f) => f.stage === is)?.type ?? d.creature?.type ?? 'new form';
    vscode.window.showInformationMessage(`✨ ${d.name} evolved into a ${type}!`, 'Show').then((b) => b === 'Show' && vscode.commands.executeCommand('devmon.open'));
  }
  lastStages = now;
}
const moveLine = (m) => `${m.kind}${m.kind === 'hit' ? ` ${m.power}` : ''}${m.status ? `, ${m.status.chance}% ${m.status.name}` : ''}`;
async function answerOffer(d, choice) { // choice: 1, 2 or 'skip'
  const who = d.name || `Egg ${d.eggNumber}`;
  const r = await cli(choice === 'skip' ? ['skip', who] : ['learn', who, String(choice)]);
  r.ok ? vscode.window.showInformationMessage(r.out.split('\n')[0].replace(/^✓ /, '')) : vscode.window.showWarningMessage(r.err || 'Could not answer the move offer.');
}
function notifyOffers(s) { // one notice per offer; the panel offers the same choices
  for (const d of s?.devmons || []) {
    if (d.offer?.status !== 'ready' || !claim(`${d.id}-offer${d.offer.level}`)) continue;
    const others = (d.moves || []).filter((m) => !m.signature), m = d.offer.move;
    const buttons = [`Replace ${others[0]?.name ?? 'slot 1'}`, `Replace ${others[1]?.name ?? 'slot 2'}`, 'Skip'];
    vscode.window.showInformationMessage(`🆕 ${d.name} can learn ${m.name} (${moveLine(m)}). Skipped or replaced moves are gone for good.`, ...buttons)
      .then((b) => { if (b === buttons[0]) answerOffer(d, 1); else if (b === buttons[1]) answerOffer(d, 2); else if (b === 'Skip') answerOffer(d, 'skip'); });
  }
}
function notifyLevelUps(s) {
  const now = Object.fromEntries((s?.devmons || []).filter((d) => d.status === 'hatched' && d.name).map((d) => [d.id, d.level || 1]));
  if (lastLevels) for (const d of s.devmons) {
    const was = lastLevels[d.id], is = now[d.id];
    if (!was || !is || is <= was || !claim(`${d.id}-lv${is}`)) continue;
    vscode.window.showInformationMessage(`⬆ ${d.name} reached Lv.${is}!`, 'Show').then((b) => b === 'Show' && vscode.commands.executeCommand('devmon.open'));
  }
  lastLevels = now; // the first read only records levels, so opening the editor never replays old level-ups
}

// ---------- status bar ----------
function barText(s) {
  if (fs.existsSync(path.join(DATA, 'paused'))) return ['⏸ devmon paused', CFG.skillDir ? 'Nothing is being recorded. Run /devmon resume to start again.' : 'Nothing is being counted. Run "devmon: Pause or resume" to start again.'];
  const d = s?.devmons?.find((x) => x.id === s.activeId);
  if (!d) return ['🥚 devmon', CFG.skillDir ? 'Run /devmon setup in Claude Code to get your starter egg' : 'Add a devmon to get started'];
  if (d.status === 'egg') return [`🥚 Egg ${d.eggNumber} ${Math.min(d.minutes || 0, 30)}/30`, `${spaceLabel(d)}: hatches after 30 active minutes`];
  if (d.status === 'hatching') return [`🐣 Egg ${d.eggNumber} hatching…`, 'Hatching…'];
  if (!d.name) return [`🐣 Egg ${d.eggNumber} hatched!`, 'Click to open, then name it'];
  const form = d.forms?.find((f) => f.stage === d.formShown) ?? d.creature;
  return [`$(sparkle) ${d.name} Lv.${d.level ?? 1}${d.evolving ? ' ✨' : ''}`, `${form?.type ? `${form.type} · ` : ''}${spaceLabel(d)}${d.traits?.length ? ` · ${d.traits.join(', ')}` : ''}`];
}

// ---------- sidebar panel ----------
class Panel {
  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.file(path.join(__dirname, 'media'));
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = crypto.randomBytes(16).toString('hex');
    const uri = (f) => view.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, 'media', f)));
    view.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${view.webview.cspSource} data:; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}' ${view.webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${uri('panel.css')}"></head>
<body><div id="tip"></div><div id="app"></div><div id="make"></div><script type="module" nonce="${nonce}" src="${uri('panel.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => {
      if (m.type === 'ready') this.post();
      if (m.type === 'details') setLayout({ details: !!m.open });
      if (m.type === 'options') listOptions().then((o) => view.webview.postMessage({ type: 'options', ...o }));
      if (m.type === 'create') createFor(String(m.key)).then((o) => view.webview.postMessage({ type: 'created', ...o }));
      if (m.type === 'add') addFromFile();
      if (m.type === 'switch') switchTo(m.id);
      if (m.type === 'order' && Array.isArray(m.ids)) setLayout({ order: m.ids.map(String) });
      if (m.type === 'learn' || m.type === 'skip') { const d = readJSON(STATE)?.devmons?.find((x) => x.id === m.id); if (d) answerOffer(d, m.type === 'skip' ? 'skip' : m.slot); }
      if (m.type === 'form' && gifts.has(m.id)) { gifts.setForm(m.id, Number(m.stage)); return refresh(); }
      if (m.type === 'form') { const d = readJSON(STATE)?.devmons?.find((x) => x.id === m.id); if (d) cli(['form', d.name || `Egg ${d.eggNumber}`, String(m.stage)]).then((r) => !r.ok && vscode.window.showWarningMessage(r.err || 'Could not change the form.')); }
      if (m.type === 'name') { const d = readJSON(STATE)?.devmons?.find((x) => x.id === m.id); if (d) nameFlow(d); }
      if (m.type === 'theme') reportTheme({ theme: vscode.workspace.getConfiguration('workbench').get('colorTheme'), kind: m.kind, accent: hex(m.accent), background: hex(m.background) }, 'panel');
    });
    view.onDidChangeVisibility(() => view.visible && this.post());
  }
  post() { this.view?.webview.postMessage({ type: 'state', compact: !!layout().compact, details: !!layout().details, canCreate: !!CFG.skillDir, ready: fs.existsSync(STATE), state: allState() }); }
}

// Adds a creature someone made or was given: a Name.devmon.json file.
async function addFromFile() {
  const home = path.join(os.homedir(), 'Downloads');
  const picked = await vscode.window.showOpenDialog({ title: 'Add a devmon from a file', openLabel: 'Add devmon', canSelectMany: true, filters: { 'devmon file': ['json'] }, ...(fs.existsSync(home) ? { defaultUri: vscode.Uri.file(home) } : {}) });
  for (const u of picked || []) {
    try { const r = gifts.add(u.fsPath); if (r.had) vscode.window.showInformationMessage(`${r.name} was already here, so its look was updated and its level kept.`); }
    catch (err) { vscode.window.showWarningMessage(`${path.basename(u.fsPath)} wasn't added: ${err.message}.`); }
  }
}

let refresh = () => {};
async function togglePause() {
  const file = path.join(DATA, 'paused'), on = !fs.existsSync(file);
  if (CFG.skillDir) { const r = await cli([on ? 'pause' : 'resume']); if (!r.ok) return vscode.window.showWarningMessage(r.err || 'Could not change it.'); }
  else if (on) { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(file, new Date().toISOString()); } else fs.rmSync(file, { force: true });
  refresh(); vscode.window.showInformationMessage(on ? 'devmon is paused. Nothing is being counted.' : 'devmon is counting again.');
}

function activate(context) {
  const panel = new Panel();
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  bar.command = 'devmon.pick'; // click: pick a devmon (or open the panel)
  refresh = () => {
    const s = allState();
    vscode.commands.executeCommand('setContext', 'devmon.isCompact', !!layout().compact);
    [bar.text, bar.tooltip] = barText(s); bar.tooltip += '\nClick to switch devmons'; bar.show();
    panel.post();
    notifyHatches(s);
    notifyLevelUps(s);
    notifyEvolutions(s);
    notifyOffers(s);
  };
  gifts.start(context, () => refresh());
  updates.start(context);
  context.subscriptions.push(
    bar,
    vscode.commands.registerCommand('devmon.pause', togglePause),
    vscode.commands.registerCommand('devmon.add', addFromFile),
    vscode.commands.registerCommand('devmon.compact', () => setLayout({ compact: true })),
    vscode.commands.registerCommand('devmon.detailed', () => setLayout({ compact: false })),
    vscode.window.registerWebviewViewProvider('devmon.panel', panel),
    vscode.commands.registerCommand('devmon.open', () => vscode.commands.executeCommand('workbench.view.extension.devmon')),
    vscode.commands.registerCommand('devmon.pick', pickDevmon),
    vscode.commands.registerCommand('devmon.name', pickUnnamed),
    vscode.workspace.onDidChangeTextDocument(onChange),
    vscode.workspace.onDidSaveTextDocument(onSave),
    vscode.window.onDidChangeActiveColorTheme(() => reportTheme(themeFromFiles(), 'theme-file')),
    { dispose: () => fs.unwatchFile(STATE) },
  );
  fs.watchFile(LAYOUT, { interval: 1500 }, refresh); context.subscriptions.push({ dispose: () => fs.unwatchFile(LAYOUT) }); // changed in another window
  fs.watchFile(STATE, { interval: 1500 }, refresh); // polling survives the CLI's atomic rename-on-write
  checkIn(context);
  const beat = setInterval(() => checkIn(context), 10 * 60000);
  context.subscriptions.push({ dispose: () => clearInterval(beat) });
  reportTheme(themeFromFiles(), 'theme-file');
  refresh();
}
function deactivate() { flush(); gifts.stop(); }
module.exports = { activate, deactivate, _test: { stripJsonc, hex, barText, onChange, flush, pending, pickDevmon } };
