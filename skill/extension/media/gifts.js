// Devmons added from a file (Name.devmon.json) instead of hatching from an egg. All their forms are drawn already.
// See examples/ in the repo for the format. The first devmon someone gets is their starter, and one from a file is no different.
// - With the /devmon skill set up, it's put in state.json like any other devmon (scripts/lib/files.mjs) and this file steps back.
// - Without the skill there is no state.json, so this file keeps its days and works out its level, by the starter's rules (the
//   tests hold it to level.mjs). It counts typing, saving, commits, and files anything else changes in the projects you have open.
// The creature is kept in <data>/gifts/<id>.creature and its days in <id>.json beside it, shared by every editor on this
// computer. Counts only: never code or file names.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFile } = require('child_process');
const DAILY_CAP = 300, EVOLVE_AT = [25, 50, 75, 100], STATS = ['hp', 'atk', 'df', 'spd'];
const STAT_OF = { minutes: 'hp', breadth: 'atk', activeDay: 'spd' };
const stageFor = (level) => 1 + EVOLVE_AT.filter((l) => level >= l).length;
const xpToNext = (level) => 5 * level;
const dayOf = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const dayNumber = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000);
const fresh = (now, starter = false) => ({ v: 2, starter, startedAt: new Date(now).toISOString(), days: {}, lastAt: 0, paused: false, toldLevel: 1, formShown: null });

// One signal, counted like an egg's: each clock minute once, and the minutes between two signals if they're at most 5 apart.
function record(save, a) { // a: { at, space? }; space is a hash of the project's folder
  const m = Math.floor(a.at / 60000), last = save.lastAt ? Math.floor(save.lastAt / 60000) : null, day = (save.days[dayOf(a.at)] ??= { min: 0 });
  if (last === null || m > last) day.min += last !== null && m - last <= 5 ? m - last : 1;
  if (a.space && !day.spaces?.includes(a.space)) day.spaces = [...(day.spaces || []), a.space].slice(0, 20);
  save.lastAt = Math.max(save.lastAt || 0, a.at);
  return save;
}

function allocate(n, w) { // n whole points split by weight, largest remainder first
  const total = STATS.reduce((a, s) => a + (w[s] || 0), 0);
  if (!total) return Object.fromEntries(STATS.map((s) => [s, n / 4]));
  const exact = STATS.map((s) => ({ s, v: (n * (w[s] || 0)) / total })), out = Object.fromEntries(exact.map(({ s, v }) => [s, Math.floor(v)]));
  let left = n - Object.values(out).reduce((a, b) => a + b, 0);
  for (const { s } of [...exact].sort((a, b) => (b.v % 1) - (a.v % 1) || STATS.indexOf(a.s) - STATS.indexOf(b.s))) { if (left-- <= 0) break; out[s]++; }
  return out;
}

const breadthOf = (d) => Math.min(20, Math.max(0, (d.spaces?.length || 0) - 1) * 5); // more than one project in a day
function compute(save, startWeights) {
  const start = allocate(12, startWeights), stats = Object.fromEntries(STATS.map((s) => [s, 2 + start[s]]));
  let level = 1, into = 0, mix = {}, streak = 0, prev = null;
  for (const day of Object.keys(save.days).sort()) {
    const d = save.days[day], min = d.min || 0, x = { minutes: min, breadth: breadthOf(d), activeDay: 0 };
    if (min >= 10) { streak = prev !== null && dayNumber(day) - prev === 1 ? streak + 1 : 1; prev = dayNumber(day); x.activeDay = 10 * (1 + (0.5 * Math.min(streak - 1, 6)) / 6); }
    const sum = Object.values(x).reduce((a, b) => a + b, 0); if (!sum) continue;
    const dayXp = Math.min(sum, DAILY_CAP), scale = dayXp / sum;
    let left = dayXp;
    while (left > 1e-9) {
      const take = Math.min(xpToNext(level) - into, left);
      for (const [k, v] of Object.entries(x)) mix[STAT_OF[k]] = (mix[STAT_OF[k]] || 0) + (v * scale * take) / dayXp;
      into += take; left -= take;
      if (into >= xpToNext(level) - 1e-9) {
        const bonus = allocate(4, mix); for (const s of STATS) stats[s] += 1 + bonus[s];
        level++; into = 0; mix = {};
        if (EVOLVE_AT.includes(level)) { const top = STATS.reduce((a, b) => (stats[b] > stats[a] ? b : a)); stats[top] += Math.max(1, Math.round(stats[top] * 0.1)); }
      }
    }
  }
  return { level, into: Math.floor(into), next: xpToNext(level), stage: stageFor(level), stats, power: Math.min(120, Math.round((40 + 1.2 * level) * 1.2)) };
}

const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const put = (f, x) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(x)); fs.renameSync(t, f); };
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// A creature file can come from anyone, so only what's expected is kept, and anything odd is refused with the reason.
const SIZES = [16, 20, 24, 28, 32], NAME = /^[\p{L}\p{N}][\p{L}\p{N} '\-]{0,19}$/u;
function check(c) {
  const no = (why) => { throw new Error(why); }, line = (x, max, what) => (typeof x === 'string' && x.trim() && x.length <= max && !/[\u0000-\u001f\u007f]/.test(x) ? x.trim() : no(`its ${what} is missing or too long`));
  if (!c || typeof c !== 'object' || !Array.isArray(c.forms)) no("it isn't a devmon file");
  if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(c.id) || c.id === 'active') no('its id should be lowercase letters, numbers and hyphens');
  if (typeof c.name !== 'string' || !NAME.test(c.name)) no('its name should be 1-20 letters, numbers, spaces, hyphens or apostrophes');
  if (typeof c.tint !== 'string' || !/^#[0-9a-f]{6}$/i.test(c.tint)) no('its tint should be a colour like #1fc9bb');
  if (c.forms.length !== SIZES.length) no('it should have five forms');
  const forms = c.forms.map((f, i) => {
    const n = SIZES[i]; if (!Array.isArray(f?.grid) || f.grid.length !== n || !f.grid.every((r) => typeof r === 'string' && r.length === n && /^[.oblsae]+$/.test(r))) no(`form ${i + 1} should be ${n} rows of ${n} characters from ". o b l s a e"`);
    return { type: line(f.type, 40, `form ${i + 1} type`), grid: f.grid };
  });
  const start = Object.fromEntries(STATS.map((s) => [s, Number.isFinite(c.start?.[s]) && c.start[s] >= 0 ? Math.min(c.start[s], 1000) : 1]));
  return { id: c.id, name: c.name, trait: line(c.trait, 30, 'trait'), move: { name: line(c.move?.name, 24, 'move name'), about: line(c.move?.about, 140, 'move description') },
    tint: c.tint, seed: Number.isInteger(c.seed) && c.seed >= 0 ? c.seed % 2 ** 32 : 1, start, forms, ...(c.from ? { from: line(c.from, 40, '"from"') } : {}) };
}
const creatures = (DATA) => { try { return fs.readdirSync(path.join(DATA, 'gifts')).filter((f) => f.endsWith('.creature')).sort(); } catch { return []; } };
const read = (DATA, f) => { try { return check(readJSON(path.join(DATA, 'gifts', f))); } catch { return null; } };
const saveOf = (DATA, id) => path.join(DATA, 'gifts', `${id}.json`);
// Whoever comes first is the starter: nothing in the skill's own list, and no other creature here.
const isFirst = (DATA, id) => !(readJSON(path.join(DATA, 'state.json'))?.devmons || []).length && !creatures(DATA).some((f) => f !== `${id}.creature`);
// Several windows and the agent share the files: take a short lock, read, change, write.
function edit(DATA, id, fn) {
  const file = saveOf(DATA, id), lock = `${file}.lock`;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.mkdirSync(lock); }
  catch { try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmdirSync(lock); } catch {} return false; }
  try {
    let s = readJSON(file); if (!s && fs.existsSync(file)) fs.renameSync(file, `${file}.broken-${Date.now()}`);
    s ??= fresh(Date.now(), isFirst(DATA, id)); s.starter ??= true; // saves from before starters were a thing were all someone's first
    fn(s); put(file, s); return true;
  } catch { return false; } finally { try { fs.rmdirSync(lock); } catch {} }
}
// After its days changed: a form someone picked gives way to a new one.
function settle(s, c) { const now = compute(s, c.start), told = s.toldLevel || 1; if (now.level > told) { if (now.stage > stageFor(told)) s.formShown = null; s.toldLevel = now.level; } return now; }
// Adds a creature file to a data folder. Also used by the installer. If that devmon is here already, its progress is kept.
function addFile(file, DATA) {
  if (fs.statSync(file).size > 200000) throw new Error('it is too big to be a devmon file');
  let c; try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error("it isn't a devmon file"); }
  c = check(c); const dir = path.join(DATA, 'gifts'), to = path.join(dir, `${c.id}.creature`), had = fs.existsSync(to); fs.mkdirSync(dir, { recursive: true }); put(to, c); if (!fs.existsSync(saveOf(DATA, c.id))) edit(DATA, c.id, () => {});
  return { id: c.id, name: c.name, had };
}

function gifts(vscode, DATA, hasSkill = false) {
  const DIR = path.join(DATA, 'gifts'), ACTIVE = path.join(DIR, 'active.json');
  const mine = (id) => saveOf(DATA, id), paused = () => fs.existsSync(path.join(DATA, 'paused'));
  let list = [], taken = new Set(), names = '', live = null, pend = null, timer = null, gone = false, told = () => {};

  const change = (id, fn) => edit(DATA, id, fn);
  const files = () => creatures(DATA);
  function load() { // true if the set of creatures changed
    const now = files(), same = now.join() === names; names = now.join();
    list = now.map((f) => read(DATA, f)).filter(Boolean);
    const since = new Map(list.map((c) => [c.id, readJSON(mine(c.id))?.startedAt || '9'])); list.sort((a, b) => (since.get(a.id) < since.get(b.id) ? -1 : since.get(a.id) > since.get(b.id) ? 1 : 0)); // oldest first, so a new one never takes over
    return !same;
  }
  // Same shape as a devmon in state.json, so the panel, the picker and the notices treat it like any other.
  function view(c) {
    const s = readJSON(mine(c.id)) || fresh(Date.now()), r = compute(s, c.start), tint = { accent: c.tint };
    const forms = c.forms.slice(0, r.stage).map((f, i) => ({ ...f, stage: i + 1, tint }));
    return { id: `gift-${c.id}`, gift: true, kind: s.starter ? 'starter' : 'gift', from: c.from || null, status: 'hatched', name: c.name, space: { label: c.from || 'Every project' }, seed: c.seed, tint,
      creature: forms.at(-1), forms, formShown: Math.min(s.formShown || r.stage, r.stage), stage: r.stage, level: r.level, xpInto: r.into, xpNext: r.next, stats: r.stats, traits: [c.trait],
      moves: [{ name: c.move.name, description: c.move.about, kind: 'hit', power: r.power, signature: true }], lastSignalAt: s.lastAt ? new Date(s.lastAt).toISOString() : null };
  }
  const here = () => list.filter((c) => !taken.has(c.id)); // the rest are in state.json now
  const has = (id) => here().some((c) => `gift-${c.id}` === id);
  // A gift is active when it was picked last. Picking another devmon anywhere (the CLI too) changes state.activeId, which ends it.
  function merge(state) {
    taken = new Set((state?.devmons || []).map((d) => d.file)); const mine = here(); if (!mine.length) return state;
    const s = state ? { ...state } : { devmons: [], activeId: null }, a = readJSON(ACTIVE);
    s.devmons = [...(state?.devmons || []), ...mine.map(view)];
    if (a && has(a.id) && (a.over ?? null) === (state?.activeId ?? null)) s.activeId = a.id; else if (!s.activeId) s.activeId = `gift-${mine[0].id}`;
    return s;
  }
  function activate(id, over = null) { try { fs.mkdirSync(DIR, { recursive: true }); if (id) put(ACTIVE, { id, over }); else fs.rmSync(ACTIVE, { force: true }); } catch {} }
  const setForm = (id, stage) => change(id.slice(5), (s) => { s.formShown = stage || null; });

  // ---------- what they count ----------
  const skip = (d) => !['file', 'vscode-remote'].includes(d.uri.scheme) || /[\\/](\.git|node_modules)[\\/]/.test(d.uri.path);
  // Once the skill is set up it does the counting, from a log this editor also writes to.
  const covered = () => hasSkill && fs.existsSync(path.join(DATA, 'state.json'));
  const spaceOf = (uri) => { const f = uri && vscode.workspace.getWorkspaceFolder(uri); return f ? sha(f.uri.toString()) : null; };
  function note(space) {
    if (!list.length || paused() || covered()) return;
    const t = Date.now(), start = () => ({ from: t, at: t, spaces: new Set(), left: list.map((c) => c.id) }); pend ??= start();
    if (t - pend.at > 60000) { flush(); pend ??= start(); }
    pend.at = t; if (space) pend.spaces.add(space);
    if (!gone) timer ??= setTimeout(flush, 5000);
  }
  function flush() {
    clearTimeout(timer); timer = null; if (!pend) return;
    const p = pend; p.left = p.left.filter((id) => !change(id, (s) => {
      record(s, { at: p.from }); record(s, { at: p.at }); for (const space of p.spaces) record(s, { at: p.at, space }); settle(s, list.find((x) => x.id === id));
    }));
    if (p.left.length) { if (!gone) timer = setTimeout(flush, 1500); return; } // another window is writing: keep it and try again
    pend = null; told();
  }
  const onChange = (e) => { if (!skip(e.document) && e.contentChanges.length) note(spaceOf(e.document.uri)); };
  // Files changed by anything else, like Claude Code or an app. Not what git ignores, and not folders that fill up on their own.
  const NOISE = /[\\/](\.git|node_modules|dist|build|out|target|coverage|vendor|venv|__pycache__|\.[^\\/]*cache|\.next|\.nuxt|\.venv|\.turbo|\.devmon[^\\/]*)([\\/]|$)|\.(log|tmp|lock|swp|sqlite|db)(-\w+)?$|~$/i;
  let asked = 0;
  function onDisk(uri) {
    if (Date.now() - asked < 20000 || !list.length || paused() || covered() || NOISE.test(uri.path)) return;
    asked = Date.now(); const space = spaceOf(uri); if (!space) return;
    if (uri.scheme !== 'file') return note(space);
    execFile('git', ['check-ignore', '-q', '--', uri.fsPath], { cwd: path.dirname(uri.fsPath), timeout: 5000 }, (err) => { if (err) note(space); else asked = 0; }); // it answers 0 when git ignores the file
  }
  // Your own new commits, from the editor or any terminal: git's log of this checkout says which were made here, not pulled.
  function watchCommits(ctx) {
    const seen = new Set(); let first = true;
    const logOf = (uri) => { // a folder inside a repo counts as that repo
      if (uri.scheme === 'file') for (let d = uri.fsPath; ; d = path.dirname(d)) { if (fs.existsSync(path.join(d, '.git', 'logs', 'HEAD'))) return vscode.Uri.file(path.join(d, '.git', 'logs', 'HEAD')); if (d === path.dirname(d)) return null; }
      return vscode.Uri.joinPath(uri, '.git', 'logs', 'HEAD');
    };
    const look = async () => {
      for (const f of vscode.workspace.workspaceFolders || []) try {
        const at = logOf(f.uri), text = at ? Buffer.from(await vscode.workspace.fs.readFile(at)).toString('utf8') : '';
        for (const l of text.trimEnd().split('\n').slice(-20)) {
          const m = /^\S+ (\S+) .*> (\d+) \S+\tcommit/.exec(l); if (!m || seen.has(m[1])) continue; seen.add(m[1]);
          if (!first && Date.now() / 1000 - Number(m[2]) < 300) note(sha(f.uri.toString()));
        }
      } catch {}
      first = false;
    };
    look(); const t = setInterval(look, 15000); ctx.subscriptions.push({ dispose: () => clearInterval(t) });
  }

  // Starts counting once there's a creature, which can be long after the editor opened.
  function follow() {
    for (const c of list) if (!fs.existsSync(mine(c.id))) change(c.id, () => {});
    for (const c of list) if (!live.saves.has(c.id)) { live.saves.add(c.id); watch(mine(c.id), () => told()); }
    if (live.on || !list.length) return; live.on = true;
    live.ctx.subscriptions.push(vscode.workspace.onDidChangeTextDocument(onChange), vscode.workspace.onDidSaveTextDocument((d) => !skip(d) && note(spaceOf(d.uri))));
    const disk = vscode.workspace.createFileSystemWatcher('**/*'); live.ctx.subscriptions.push(disk, disk.onDidCreate(onDisk), disk.onDidChange(onDisk), disk.onDidDelete(onDisk));
    watchCommits(live.ctx);
  }
  const watch = (f, fn) => { fs.watchFile(f, { interval: 3000 }, fn); live.ctx.subscriptions.push({ dispose: () => fs.unwatchFile(f, fn) }); };
  function start(ctx, changed) {
    gone = false; told = changed; live = { ctx, on: false, saves: new Set() }; load(); follow();
    for (const f of [ACTIVE, path.join(DATA, 'paused')]) watch(f, () => told());
    watch(DIR, () => { if (names !== files().join()) { load(); follow(); told(); } }); // added or removed from another window, or by the installer
  }
  function add(file) { const r = addFile(file, DATA); load(); follow(); told(); return r; }
  return { merge, has, activate, setForm, start, add, stop: () => { gone = true; flush(); } };
}
module.exports = Object.assign(gifts, { check, addFile, creatures, read, saveOf, edit, fresh, record, compute, breadthOf, dayOf, stageFor, xpToNext });
