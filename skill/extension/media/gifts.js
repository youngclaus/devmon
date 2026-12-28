// Devmons added from a file (Name.devmon.json) instead of hatching from an egg. All their forms are drawn already.
// See examples/ in the repo for the format. They count typing, saving and your own commits in any project, on a quicker curve
// than eggs: about a month to Lv.100 at five very busy days a week, about three months at three ordinary ones.
// The creature is kept in <data>/gifts/<id>.creature and its progress in <id>.json beside it, shared by every editor on this computer. Counts only: never code or file names.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const DAILY_CAP = 300, EVOLVE_AT = [25, 50, 75, 100], STATS = ['hp', 'atk', 'df', 'spd'];
const STAT_OF = { minutes: 'hp', typed: 'atk', commits: 'df', activeDay: 'spd' };
const stageFor = (level) => 1 + EVOLVE_AT.filter((l) => level >= l).length;
const xpToNext = (level) => Math.round(40 + 0.45 * level);
const soft = (units, linearUpTo) => (units <= linearUpTo ? units : linearUpTo + (linearUpTo * Math.log2(units / linearUpTo)) / 2);
const dayOf = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const dayNumber = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000);
const fresh = (now) => ({ v: 1, startedAt: new Date(now).toISOString(), days: {}, lastAt: 0, commits: [], paused: false, toldLevel: 1, formShown: null });

// One batch of activity. Time counts between two actions 5 minutes apart or less; nothing after the last action counts.
function record(save, a) { // a: { at, from?, lines?, commit? }
  const from = Math.min(a.from || a.at, a.at);
  const day = (save.days[dayOf(a.at)] ??= { min: 0, lines: 0, commits: 0 });
  let ms = 0;
  if (save.lastAt && from > save.lastAt && from - save.lastAt <= 5 * 60000) ms += from - save.lastAt;
  ms += Math.max(0, a.at - Math.max(from, save.lastAt || 0));
  day.min += ms / 60000;
  if (a.lines) day.lines += a.lines;
  if (a.commit && !save.commits.includes(a.commit)) { day.commits += 1; save.commits = [...save.commits, a.commit].slice(-200); }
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

function compute(save, startWeights) {
  const start = allocate(12, startWeights), stats = Object.fromEntries(STATS.map((s) => [s, 2 + start[s]]));
  let level = 1, into = 0, mix = {}, streak = 0, prev = null;
  for (const day of Object.keys(save.days).sort()) {
    const d = save.days[day], x = { minutes: d.min, typed: soft(d.lines / 10, 20), commits: Math.min(d.commits, 10) * 5, activeDay: 0 };
    if (d.min >= 10) { streak = prev !== null && dayNumber(day) - prev === 1 ? streak + 1 : 1; prev = dayNumber(day); x.activeDay = 10 * (1 + (0.5 * Math.min(streak - 1, 6)) / 6); }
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
  return { id: c.id, name: c.name, trait: line(c.trait, 30, 'trait'), move: { name: line(c.move?.name, 30, 'move name'), about: line(c.move?.about, 160, 'move description') },
    tint: c.tint, seed: Number.isInteger(c.seed) && c.seed >= 0 ? c.seed % 2 ** 32 : 1, start, forms, ...(c.from ? { from: line(c.from, 40, '"from"') } : {}) };
}
// Adds a creature file to a data folder. Also used by the installer. If that devmon is here already, its progress is kept.
function addFile(file, DATA) {
  if (fs.statSync(file).size > 200000) throw new Error('it is too big to be a devmon file');
  let c; try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error("it isn't a devmon file"); }
  c = check(c); const dir = path.join(DATA, 'gifts'), to = path.join(dir, `${c.id}.creature`), had = fs.existsSync(to); fs.mkdirSync(dir, { recursive: true }); put(to, c);
  return { id: c.id, name: c.name, had };
}

function gifts(vscode, DATA) {
  const DIR = path.join(DATA, 'gifts'), ACTIVE = path.join(DIR, 'active.json');
  const saveOf = (id) => path.join(DIR, `${id}.json`), paused = () => fs.existsSync(path.join(DATA, 'paused'));
  let list = [], names = '', live = null, pend = null, timer = null, gone = false, told = () => {};

  // Several windows share the files: take a short lock, read, change, write.
  function change(id, fn) {
    const file = saveOf(id), lock = `${file}.lock`;
    try { fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(lock); }
    catch { try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmdirSync(lock); } catch {} return false; }
    try {
      let s = readJSON(file); if (!s && fs.existsSync(file)) fs.renameSync(file, `${file}.broken-${Date.now()}`);
      s ??= fresh(Date.now()); fn(s); put(file, s); return true;
    } catch { return false; } finally { try { fs.rmdirSync(lock); } catch {} }
  }
  const files = () => { try { return fs.readdirSync(DIR).filter((f) => f.endsWith('.creature')).sort(); } catch { return []; } };
  function load() { // true if the set of creatures changed
    const now = files(), same = now.join() === names; names = now.join();
    list = now.flatMap((f) => { try { return [check(readJSON(path.join(DIR, f)))]; } catch { return []; } });
    const since = new Map(list.map((c) => [c.id, readJSON(saveOf(c.id))?.startedAt || '9'])); list.sort((a, b) => (since.get(a.id) < since.get(b.id) ? -1 : since.get(a.id) > since.get(b.id) ? 1 : 0)); // oldest first, so a new one never takes over
    return !same;
  }
  // Same shape as a devmon in state.json, so the panel, the picker and the notices treat it like any other.
  function view(c) {
    const s = readJSON(saveOf(c.id)) || fresh(Date.now()), r = compute(s, c.start), tint = { accent: c.tint };
    const forms = c.forms.slice(0, r.stage).map((f, i) => ({ ...f, stage: i + 1, tint }));
    return { id: `gift-${c.id}`, gift: true, kind: 'gift', status: 'hatched', name: c.name, space: { label: c.from || 'Every project' }, seed: c.seed, tint,
      creature: forms.at(-1), forms, formShown: Math.min(s.formShown || r.stage, r.stage), stage: r.stage, level: r.level, xpInto: r.into, xpNext: r.next, stats: r.stats, traits: [c.trait],
      moves: [{ name: c.move.name, description: c.move.about, kind: 'hit', power: r.power, signature: true }], lastSignalAt: s.lastAt ? new Date(s.lastAt).toISOString() : null };
  }
  const has = (id) => list.some((c) => `gift-${c.id}` === id);
  // A gift is active when it was picked last. Picking another devmon anywhere (the CLI too) changes state.activeId, which ends it.
  function merge(state) {
    if (!list.length) return state;
    const s = state ? { ...state } : { devmons: [], activeId: null }, a = readJSON(ACTIVE);
    s.devmons = [...(state?.devmons || []), ...list.map(view)];
    if (a && has(a.id) && (a.over ?? null) === (state?.activeId ?? null)) s.activeId = a.id; else if (!s.activeId) s.activeId = `gift-${list[0].id}`;
    return s;
  }
  function activate(id, over = null) { try { fs.mkdirSync(DIR, { recursive: true }); if (id) put(ACTIVE, { id, over }); else fs.rmSync(ACTIVE, { force: true }); } catch {} }
  const setForm = (id, stage) => change(id.slice(5), (s) => { s.formShown = stage || null; });

  // ---------- what they count ----------
  const skip = (d) => !['file', 'vscode-remote'].includes(d.uri.scheme) || /[\\/](\.git|node_modules)[\\/]/.test(d.uri.path);
  function note(x) {
    if (!list.length || paused()) return;
    const t = Date.now(), start = () => ({ from: t, at: t, lines: 0, commits: [], left: list.map((c) => c.id) }); pend ??= start();
    if (t - pend.at > 5 * 60000) { flush(); pend ??= start(); }
    pend.at = t; pend.lines += x.lines || 0; if (x.commit) pend.commits.push(x.commit);
    if (!gone) timer ??= setTimeout(flush, 5000);
  }
  function flush() {
    clearTimeout(timer); timer = null; if (!pend) return;
    const p = pend; p.left = p.left.filter((id) => !change(id, (s) => {
      record(s, { at: p.at, from: p.from, lines: p.lines }); for (const c of p.commits) record(s, { at: p.at, commit: c });
      const c = list.find((x) => x.id === id), now = compute(s, c.start); if (now.level > (s.toldLevel || 1)) { if (now.stage > stageFor(s.toldLevel || 1)) s.formShown = null; s.toldLevel = now.level; }
    }));
    if (p.left.length) { if (!gone) timer = setTimeout(flush, 1500); return; } // another window is writing: keep it and try again
    pend = null; told();
  }
  function onChange(e) {
    if (skip(e.document) || !e.contentChanges.length) return;
    let n = 0; for (const c of e.contentChanges) n += (c.text.match(/\n/g) || []).length + c.range.end.line - c.range.start.line;
    note({ lines: n || (pend?.lines ? 0 : 1) }); // typing within a line still counts a little, once per batch
  }
  // Your own new commits, from the editor or the terminal, through the built-in Git extension.
  async function watchGit(ctx) {
    const ext = vscode.extensions.getExtension('vscode.git');
    let api; try { api = (ext.isActive ? ext.exports : await ext.activate()).getAPI(1); } catch { return watchLog(ctx); }
    const add = (repo) => {
      let last = repo.state.HEAD?.commit || null;
      ctx.subscriptions.push(repo.state.onDidChange(async () => {
        const head = repo.state.HEAD?.commit; if (!head || head === last) return; const before = last; last = head; if (!before) return;
        try {
          const c = await repo.getCommit(head), mine = (await repo.getConfig('user.email').catch(() => '')) || (await repo.getGlobalConfig('user.email').catch(() => ''));
          const recent = Math.abs(Date.now() - new Date(c.commitDate || c.authorDate).getTime()) < 5 * 60000;
          if (recent && (!mine || (c.authorEmail || '').toLowerCase() === mine.trim().toLowerCase())) note({ commit: sha(head) });
        } catch {}
      }));
    };
    api.repositories.forEach(add); ctx.subscriptions.push(api.onDidOpenRepository(add));
  }
  // In WSL, SSH and containers the Git extension runs on the other side, so read git's own log of this checkout instead.
  function watchLog(ctx) {
    const seen = new Set(); let first = true;
    const look = async () => {
      for (const f of vscode.workspace.workspaceFolders || []) try {
        const text = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(f.uri, '.git', 'logs', 'HEAD'))).toString('utf8');
        for (const l of text.trimEnd().split('\n').slice(-20)) {
          const m = /^\S+ (\S+) .*> (\d+) \S+\tcommit/.exec(l); if (!m || seen.has(m[1])) continue; seen.add(m[1]);
          if (!first && Date.now() / 1000 - Number(m[2]) < 300) note({ commit: sha(m[1]) });
        }
      } catch {}
      first = false;
    };
    look(); const t = setInterval(look, 15000); ctx.subscriptions.push({ dispose: () => clearInterval(t) });
  }

  // Starts counting once there's a creature, which can be long after the editor opened.
  function follow() {
    for (const c of list) if (!fs.existsSync(saveOf(c.id))) change(c.id, () => {});
    for (const c of list) if (!live.saves.has(c.id)) { live.saves.add(c.id); watch(saveOf(c.id), () => told()); }
    if (live.on || !list.length) return; live.on = true;
    live.ctx.subscriptions.push(vscode.workspace.onDidChangeTextDocument(onChange), vscode.workspace.onDidSaveTextDocument((d) => !skip(d) && note({})));
    watchGit(live.ctx).catch(() => {});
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
module.exports = Object.assign(gifts, { check, addFile, fresh, record, compute, dayOf, stageFor, xpToNext });
