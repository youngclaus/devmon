// Turns the event log into active minutes per devmon, with the strict timer:
// - a signal is an event inside a devmon's space; each signal's clock minute counts once
// - the minutes between two signals count only if they're at most 5 apart, with no sleep, restart or
//   session end in between; nothing after the last signal ever counts
// - eggs start hatching at 30 (design.mjs then designs the creature); later minutes carry into leveling
// Work resumes from a checkpoint (file + byte offset), so each run only reads new events.
import { readdirSync, existsSync, openSync, readSync, fstatSync, closeSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { P } from './paths.mjs';
import { loadState, saveState, readJSON, writeJSON } from './store.mjs';
import { resolvePendingTints } from './surface.mjs';
import { adopt } from './files.mjs';

export const HATCH = 30, GAP = 5, SLEEP = 2;
const minuteOf = (t) => Math.floor(Date.parse(t) / 60000);
export const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const normed = new Map(); // the same few thousand paths come up again and again
const norm = (p) => {
  if (!p) return '';
  let n = normed.get(p);
  if (n === undefined) { if (normed.size > 50000) normed.clear(); n = p.replace(/\\/g, '/').replace(/\/+$/, ''); normed.set(p, n); }
  return n;
};
export const inside = (path, root) => { if (!path || !root) return false; const p = norm(path), r = norm(root); return p.startsWith(r) && (p.length === r.length || p[r.length] === '/'); };

export function matches(space, e) {
  if (e.src === 'agent') return false;
  if (space.type === 'broad') return true;
  if (space.type === 'tool') return space.key === 'tool:claude-code' && e.src === 'claude-code';
  if (space.type === 'repo') return (e.src === 'git' && norm(e.repo) === norm(space.root))
    || (e.src === 'claude-code' && (inside(e.file, space.root) || inside(e.cwd, space.root)))
    || (e.src === 'editor' && inside(e.file, space.root)); // typing and saving in VS Code / Cursor
  if (space.type === 'folder') return ((e.src === 'folder' || e.src === 'editor') && inside(e.file, space.root))
    || (e.src === 'claude-code' && inside(e.file, space.root));
  if (space.type === 'app') return e.src === 'app' && `app:${e.app}` === space.key;
  return false;
}
// Active minutes per day for a devmon that counts everything, straight from the log. Same rules as update() below.
export function minutesByDay(events, from) {
  const out = {}, gaps = []; let last = null, ended = false, tick = null;
  for (const e of events) {
    const m = minuteOf(e.t); if (Number.isNaN(m)) continue;
    if (e.src === 'agent') { if (tick !== null && m - tick > SLEEP) gaps.push([tick, m]); tick = Math.max(tick ?? m, m); continue; }
    if (e.t < from) continue;
    if (last !== null && m <= last) { if (endsSession(e)) ended = true; continue; }
    const near = last !== null && !ended && m - last <= GAP && !gaps.some(([x, y]) => x < m && y > last), day = localDay(e.t);
    out[day] = (out[day] || 0) + (near ? m - last : 1); last = m; ended = endsSession(e);
  }
  return { daily: out, last, ended };
}
const blank = () => ({ file: null, offset: 0, lastTick: null, blocked: [], falseTicks: [], claudeSeen: false, trackers: {} });
// Puts devmons that came as files into the state (files.mjs), with their minutes so far. Call it inside the lock, then save.
export function adoptFiles(s) { const ck = readJSON(P.incubator, null) ?? blank(), n = adopt(s, ck); if (n) writeJSON(P.incubator, ck); return n; }
const endsSession = (e) => e.src === 'claude-code' && e.kind === 'SessionEnd';

// One writer at a time: the agent and the CLI can run together.
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function withLock(fn) {
  for (let i = 0; i < 80; i++) {
    try { mkdirSync(P.lock); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(P.lock).mtimeMs > 30000) rmSync(P.lock, { recursive: true, force: true }); } catch {}
      sleep(25); continue;
    }
    try { return fn(); } finally { rmSync(P.lock, { recursive: true, force: true }); }
  }
  return null; // busy: skip this round, the next one catches up
}

function newEvents(ck) {
  const out = [];
  if (!existsSync(P.events)) return out;
  for (const f of readdirSync(P.events).filter((x) => x.endsWith('.jsonl')).sort()) {
    if (ck.file && f < ck.file) continue;
    const start = f === ck.file ? ck.offset : 0;
    const fd = openSync(join(P.events, f), 'r');
    try {
      const size = fstatSync(fd).size;
      if (size <= start) { ck.file = f; ck.offset = start; continue; }
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      const end = buf.lastIndexOf(0x0a); // stop at the last full line; a line being written is read next time
      if (end < 0) { ck.file = f; ck.offset = start; continue; }
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) { try { out.push(JSON.parse(line)); } catch {} }
      ck.file = f; ck.offset = start + end + 1;
    } finally { closeSync(fd); }
  }
  return out;
}

export function update() {
  return withLock(() => {
    const s = loadState();
    if (!s) return null;
    const ck = readJSON(P.incubator, blank());
    const events = newEvents(ck);
    const hatched = [];
    for (const e of events) {
      const m = minuteOf(e.t);
      if (Number.isNaN(m)) continue;
      if (e.src === 'agent') {
        if (ck.lastTick !== null && m - ck.lastTick > SLEEP) ck.blocked.push([ck.lastTick, m]); // asleep or off
        ck.lastTick = Math.max(ck.lastTick ?? m, m);
        if (e.claude) ck.claudeSeen = true; else ck.falseTicks.push(m);
        continue;
      }
      for (const d of s.devmons) {
        if (d.retired || d.stashed || Date.parse(e.t) < Date.parse(d.createdAt) || !matches(d.space, e)) continue; // stashed devmons earn nothing
        const tr = (ck.trackers[d.id] ??= { last: null, ended: false });
        if (tr.last !== null && m <= tr.last) { if (endsSession(e)) tr.ended = true; continue; }
        const blocked = (a, b) => ck.blocked.some(([x, y]) => x < b && y > a)
          // Claude Code's timer also stops when the agent saw no claude process (only once we know detection works)
          || (d.space.type === 'tool' && ck.claudeSeen && ck.falseTicks.some((f) => f > a && f < b));
        const credited = tr.last !== null && !tr.ended && m - tr.last <= GAP && !blocked(tr.last, m);
        const add = credited ? m - tr.last : 1;
        d.minutes = (d.minutes || 0) + add;
        const day = localDay(e.t); (d.daily ??= {})[day] = (d.daily[day] || 0) + add; // leveling needs minutes per day
        tr.last = m; tr.ended = endsSession(e);
        d.lastSignalAt = e.t;
        if (d.status === 'egg' && d.minutes >= HATCH) {
          // the surface this activity came from decides a repo devmon's theme at hatch
          const surface = e.src === 'editor' ? e.app || 'editor' : e.src === 'claude-code' ? 'claude-code' : 'git';
          Object.assign(d, { status: 'hatching', hatch: { at: e.t, surface } });
          (d.history ??= []).push({ t: e.t, kind: 'hatching', surface });
          hatched.push(d);
        }
      }
    }
    let latest = ck.lastTick ?? 0; // a loop, not Math.max(...): the first run can see a very large backlog
    for (const e of events) latest = Math.max(latest, minuteOf(e.t) || 0);
    ck.blocked = ck.blocked.filter(([, y]) => y >= latest - 2 * GAP); // older entries can't affect a 5-minute gap
    ck.falseTicks = ck.falseTicks.filter((f) => f >= latest - 2 * GAP);
    const tinted = resolvePendingTints(s), added = adopt(s, ck);
    if (events.length || tinted || added) saveState(s);
    writeJSON(P.incubator, ck);
    return { state: s, hatched };
  });
}
