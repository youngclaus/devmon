// Leveling: XP per devmon from its own space, levels (5 x L to go from L to L+1, no cap) and stats (HP, ATK, DF, SPD).
// Everything is recomputed from the event log and the incubator's per-day minutes, so tuning a rate recalculates it.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { P } from './paths.mjs';
import { matches, inside, localDay, HATCH, withLock } from './incubate.mjs';
import { loadState, saveState } from './store.mjs';
import { queueOffers } from './design.mjs';
import { grow } from './files.mjs';

// The starter, and any other devmon that covers everything (a second one added from a file).
const isBroad = (d) => d.kind === 'starter' || d.space.type === 'broad';
export const DAILY_CAP = 300;
export const EVOLVE_AT = [25, 50, 75, 100];             // Lv.25, 50, 75 and 100: stages 2 to 5
export const stageForLevel = (level) => 1 + EVOLVE_AT.filter((l) => level >= l).length;
export const xpToNext = (level) => 5 * level;
// Rates. The first block was decided; the second are defaults to tune in testing.
export const RATES = {
  minute: 1, typedPer: 10, agentPer: 20, tokensPer: 2000, commit: 5, commitsPerDay: 10, activeDay: 10, streakMax: 1.5,
  wordsPer: 25, noteCheckpoint: 3, checkpointsPerDay: 15, uptimePer: 10, breadthPerSpace: 5, breadthMax: 20,
  milestone: { egg: 20, hatch: 50, level: 10, evolution: 100 },
};
// Which stat each source's XP builds.
const STAT_OF = { minutes: 'hp', uptime: 'hp', typed: 'atk', words: 'atk', agent: 'atk', tokens: 'atk', breadth: 'atk',
                  commits: 'df', checkpoints: 'df', milestones: 'df', activeDay: 'spd' };
export const STATS = ['hp', 'atk', 'df', 'spd'];
export const SOURCE_LABEL = { minutes: 'active time', uptime: 'dev server uptime', typed: 'typed lines', words: 'words written',
  agent: 'agent edits', tokens: 'tokens', breadth: 'breadth across spaces', commits: 'commits', checkpoints: 'note checkpoints',
  milestones: 'other devmons\' milestones', activeDay: 'active days and streaks' };

// Linear to a point, then logarithmic: big days still count, but flatten out.
const soft = (units, linearUpTo) => (units <= linearUpTo ? units : linearUpTo + linearUpTo * Math.log2(units / linearUpTo) / 2);

export function readEvents() {
  if (!existsSync(P.events)) return [];
  const out = [];
  for (const f of readdirSync(P.events).filter((x) => x.endsWith('.jsonl')).sort())
    for (const line of readFileSync(join(P.events, f), 'utf8').split('\n')) { if (line) try { out.push(JSON.parse(line)); } catch {} }
  return out;
}

// Efficiency: output per 10k tokens on a day, against the user's own previous-30-day average -> 0.5..1.5x.
function efficiencyByDay(events) {
  const day = {};
  for (const e of events) {
    if (e.src === 'claude-code' && e.kind === 'PostToolUse') (day[localDay(e.t)] ??= { out: 0, tok: 0 }).out += (e.added || 0) + (e.removed || 0);
    if (e.src === 'git') (day[localDay(e.t)] ??= { out: 0, tok: 0 }).out += 20;
    if (e.kind === 'tokens') (day[localDay(e.t)] ??= { out: 0, tok: 0 }).tok += e.tokens || 0;
  }
  const days = Object.keys(day).sort(), ratio = {}, mult = {};
  for (const d of days) if (day[d].tok > 0) ratio[d] = day[d].out / (day[d].tok / 10000);
  days.forEach((d, i) => {
    const prior = days.slice(Math.max(0, i - 30), i).map((x) => ratio[x]).filter((x) => x !== undefined);
    const base = prior.length ? prior.reduce((a, b) => a + b, 0) / prior.length : null;
    mult[d] = ratio[d] === undefined || !base ? 1 : Math.max(0.5, Math.min(1.5, ratio[d] / base));
  });
  return mult;
}

// Raw XP per source per day for one devmon (before the daily cap). `from`/`until` bound the period.
function sourcesByDay(d, events, eff, { from, until = '9999' }) {
  const days = {}, at = (t) => (days[localDay(t)] ??= {});
  const add = (t, src, v) => { if (v > 0) { const b = at(t); b[src] = (b[src] || 0) + v; } };
  const raw = {}; // per day: lines and counts before rates
  const r = (t) => (raw[localDay(t)] ??= { typed: 0, agent: 0, tokens: 0, commits: 0, words: 0, checkpoints: 0, uptime: 0 });
  // dev server uptime needs the last action inside each server's repo; which repos a path is in is looked up once
  const servers = [...new Set(events.filter((e) => e.kind === 'devserver').map((e) => e.repo))], lastIn = {}, reposOf = new Map();
  const stashedAt = (t) => (d.stashPeriods || []).some((p) => t >= p.from && (!p.to || t <= p.to)); // stashed: nothing counts
  for (const e of events) {
    if (e.t < from || e.t > until || stashedAt(e.t)) continue;
    if (e.src !== 'agent' && e.src !== 'app') for (const k of [e.repo, e.root, e.cwd, e.file]) if (k) {
      let into = reposOf.get(k); if (!into) reposOf.set(k, into = servers.filter((x) => inside(k, x)));
      if (into.length) { const ms = Date.parse(e.t); for (const x of into) lastIn[x] = ms; }
    }
    if (e.kind === 'devserver') {
      const ours = isBroad(d) || (d.space.type === 'repo' && inside(e.repo, d.space.root));
      const recent = lastIn[e.repo] !== undefined && Date.parse(e.t) - lastIn[e.repo] <= 10 * 60000;
      if (ours && recent) r(e.t).uptime += 1;
      continue;
    }
    if (!matches(d.space, e)) continue;
    if (e.src === 'editor' && e.kind === 'edit') r(e.t).typed += (e.added || 0) + (e.removed || 0) || 1;
    if (e.src === 'claude-code' && e.kind === 'PostToolUse') r(e.t).agent += (e.added || 0) + (e.removed || 0);
    if (e.kind === 'tokens') r(e.t).tokens += e.tokens || 0;
    if (e.src === 'git') r(e.t).commits += 1;
    if (e.src === 'folder') { r(e.t).words += e.wordsAdded || 0; if (e.kind === 'create' || e.linksAdded > 0) r(e.t).checkpoints += 1; }
  }
  const broad = isBroad(d); // the starter never earns from scoped metrics, only time, rhythm, breadth, uptime
  for (const [day, x] of Object.entries(raw)) {
    const t = `${day}T12:00:00`;
    if (broad) { add(t, 'uptime', x.uptime / RATES.uptimePer); continue; }
    add(t, 'typed', soft(x.typed / RATES.typedPer, 20));
    add(t, 'agent', (x.agent / RATES.agentPer) * (eff[day] ?? 1));
    add(t, 'tokens', x.tokens / RATES.tokensPer);
    add(t, 'commits', Math.min(x.commits, RATES.commitsPerDay) * RATES.commit);
    add(t, 'words', soft(x.words / RATES.wordsPer, 20));
    add(t, 'checkpoints', Math.min(x.checkpoints, RATES.checkpointsPerDay) * RATES.noteCheckpoint);
    add(t, 'uptime', x.uptime / RATES.uptimePer);
  }
  return days;
}

// Allocate `n` whole points across stats in proportion to weights (largest remainder; deterministic ties).
function allocate(n, weights) {
  const total = STATS.reduce((a, s) => a + (weights[s] || 0), 0);
  if (!total) return Object.fromEntries(STATS.map((s, i) => [s, i < n % 4 ? Math.ceil(n / 4) : Math.floor(n / 4)]));
  const exact = STATS.map((s) => ({ s, v: (n * (weights[s] || 0)) / total }));
  const out = Object.fromEntries(exact.map(({ s, v }) => [s, Math.floor(v)]));
  let left = n - Object.values(out).reduce((a, b) => a + b, 0);
  for (const { s } of [...exact].sort((a, b) => (b.v % 1) - (a.v % 1) || STATS.indexOf(a.s) - STATS.indexOf(b.s))) { if (left-- <= 0) break; out[s]++; }
  return out;
}
const statWeights = (bySource) => { const w = {}; for (const [src, v] of Object.entries(bySource)) w[STAT_OF[src]] = (w[STAT_OF[src]] || 0) + v; return w; };

export function computeDevmon(d, events, eff, milestones = []) {
  if (d.status !== 'hatched') return null;
  const hatchAt = d.hatch?.at || d.hatchedAt;
  // 1. Lv.1 budget: 20 points, 2 per stat guaranteed, 12 split by how incubation was spent.
  const inc = Object.values(sourcesByDay(d, events, eff, { from: d.createdAt, until: hatchAt })).reduce((acc, b) => { for (const [k, v] of Object.entries(b)) acc[k] = (acc[k] || 0) + v; return acc; }, {});
  inc.minutes = HATCH; // every egg spent 30 active minutes
  const hatchSplit = allocate(12, d.start ?? statWeights(inc));
  const stats = Object.fromEntries(STATS.map((s) => [s, 2 + hatchSplit[s]]));
  const statFrom = Object.fromEntries(STATS.map((s) => [s, { hatch: 2 + hatchSplit[s], levels: 0, evolution: 0, sources: {} }]));

  // 2. XP per day after hatching: minutes past 30 (incubator), the event sources, active-day streaks, milestones.
  const days = sourcesByDay(d, events, eff, { from: hatchAt });
  let skip = d.file ? 0 : HATCH; // one from a file had no egg
  const minuteDays = Object.keys(d.daily || {}).sort();
  for (const day of minuteDays) { const m = d.daily[day], use = Math.max(0, m - skip); skip = Math.max(0, skip - m); if (use) (days[day] ??= {}).minutes = use * RATES.minute; }
  let streak = 0, prev = null;
  for (const day of minuteDays) {
    if ((d.daily[day] || 0) < 10) continue;
    streak = prev && (Date.parse(day) - Date.parse(prev)) / 86400000 === 1 ? streak + 1 : 1; prev = day;
    if (day >= localDay(hatchAt)) (days[day] ??= {}).activeDay = RATES.activeDay * (1 + (RATES.streakMax - 1) * Math.min(streak - 1, 6) / 6);
  }
  if (isBroad(d)) {
    for (const m of milestones) if (m.t >= hatchAt) { const b = (days[localDay(m.t)] ??= {}); b.milestones = (b.milestones || 0) + RATES.milestone[m.kind]; }
    const spaces = {}; // breadth: distinct spaces active per day
    for (const e of events) if (e.t >= hatchAt && e.src !== 'agent') { const k = e.repo || e.root || e.cwd || e.app; if (k) (spaces[localDay(e.t)] ??= new Set()).add(k); }
    for (const [day, v] of Object.entries(d.breadth || {})) (days[day] ??= {}).breadth = v; // from before the skill was set up
    for (const [day, set] of Object.entries(spaces)) if (set.size > 1) { const b = (days[day] ??= {}); b.breadth = Math.max(b.breadth || 0, Math.min(RATES.breadthMax, (set.size - 1) * RATES.breadthPerSpace)); }
  }

  // 3. Walk the days: apply the daily cap, level up, and split each level's 4 bonus points by its XP sources.
  let level = 1, into = 0, total = 0, mix = {}; const levelUps = [], log = [];
  for (const day of Object.keys(days).sort()) {
    const raw = days[day], sum = Object.values(raw).reduce((a, b) => a + b, 0);
    if (!sum) continue;
    const scale = Math.min(1, DAILY_CAP / sum), gained = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v * scale]));
    const dayXp = sum * scale; total += dayXp;
    log.push({ day, xp: Math.round(dayXp), sources: Object.fromEntries(Object.entries(gained).map(([k, v]) => [k, Math.round(v * 10) / 10])), capped: scale < 1 });
    let left = dayXp;
    while (left > 0) {
      const need = xpToNext(level) - into, take = Math.min(need, left), frac = take / dayXp;
      for (const [k, v] of Object.entries(gained)) mix[k] = (mix[k] || 0) + v * frac;
      into += take; left -= take;
      if (into >= xpToNext(level) - 1e-9) {
        const bonus = allocate(4, statWeights(mix));
        for (const s of STATS) { stats[s] += 1 + bonus[s]; statFrom[s].levels += 1; }
        for (const s of STATS) if (bonus[s]) { // credit the bonus to the sources behind that stat this level
          const srcs = Object.entries(mix).filter(([k]) => STAT_OF[k] === s), tot = srcs.reduce((a, [, v]) => a + v, 0);
          for (const [k, v] of srcs) statFrom[s].sources[k] = (statFrom[s].sources[k] || 0) + bonus[s] * (v / tot);
        }
        level++; into = 0; mix = {}; levelUps.push({ day, level });
        if (EVOLVE_AT.includes(level)) { // evolution: a one-time +10% to the strongest stat (ties: HP, ATK, DF, SPD order)
          const top = STATS.reduce((a, b) => (stats[b] > stats[a] ? b : a));
          const boost = Math.max(1, Math.round(stats[top] * 0.1));
          stats[top] += boost; statFrom[top].evolution += boost;
        }
      }
    }
  }
  return { level, xp: Math.round(total), into: Math.floor(into), next: xpToNext(level), stats, statFrom, levelUps, log };
}

// Every hatched devmon. The starter goes last: its milestones come from the others.
export function computeAll(state, events = readEvents()) {
  const eff = efficiencyByDay(events), out = {}, milestones = [];
  for (const d of state.devmons.filter((x) => !isBroad(x))) {
    milestones.push({ t: d.createdAt, kind: 'egg' });
    if (d.status === 'hatched') milestones.push({ t: d.hatch?.at || d.hatchedAt, kind: 'hatch' });
    const r = computeDevmon(d, events, eff);
    if (r) { out[d.id] = r; for (const u of r.levelUps) { milestones.push({ t: `${u.day}T12:00:00`, kind: 'level' }); if (EVOLVE_AT.includes(u.level)) milestones.push({ t: `${u.day}T12:00:00`, kind: 'evolution' }); } }
  }
  for (const d of state.devmons.filter(isBroad)) { const r = computeDevmon(d, events, eff, milestones); if (r) out[d.id] = r; }
  return out;
}

// Store the results on each devmon (the status line and editor read them from state).
export function applyLevels(state, results) {
  let changed = false;
  for (const d of state.devmons) {
    const r = results[d.id]; if (!r) continue;
    const next = { level: r.level, xp: r.xp, xpInto: r.into, xpNext: r.next, stats: r.stats };
    if (JSON.stringify(next) !== JSON.stringify({ level: d.level, xp: d.xp, xpInto: d.xpInto, xpNext: d.xpNext, stats: d.stats })) { Object.assign(d, next); changed = true; }
  }
  return changed;
}

// Recompute and store levels for everyone (run by the agent every minute, and by commands before showing anything).
// Also queues an evolution when a devmon's level calls for a later stage than its art shows (one stage at a time).
export function refreshLevels() {
  const now = loadState(); if (!now) return null;
  const results = computeAll(now, readEvents()); // the slow part, done before taking the lock so nothing waits on it
  return withLock(() => {
    const s = loadState(); if (!s) return null;
    let changed = applyLevels(s, results);
    for (const d of s.devmons) {
      if (d.status !== 'hatched' || !d.creature || d.evolving) continue;
      while (d.ready && stageForLevel(d.level || 1) > d.stage && grow(d)) changed = true; // its forms came with it, so nothing needs drawing
      if (stageForLevel(d.level || 1) > (d.stage || 1)) { d.evolving = { to: (d.stage || 1) + 1, since: new Date().toISOString() }; changed = true; }
    }
    for (const d of s.devmons) if (queueOffers(d)) changed = true;
    if (changed) saveState(s);
    return s;
  });
}
