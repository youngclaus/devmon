// Traits: patterns in how a devmon's space was worked, judged over a period (incubation, or since the last stage).
// Automatic and never user-edited: 1 at hatch, at most 3, and each evolution adds or swaps one.
import { extname } from 'node:path';
import { matches, localDay } from './incubate.mjs';

export const MAX_TRAITS = 3;
const SESSION_GAP = 30 * 60000; // a pause longer than this starts a new session
const LANGS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'py', 'rs', 'go', 'rb', 'java', 'cs', 'c', 'cpp', 'swift', 'kt', 'sql', 'css', 'scss', 'html', 'sh', 'vue', 'svelte', 'php', 'ex', 'hs', 'scala', 'dart', 'lua', 'zig']);

// Measurements over a period, from the devmon's own signals.
export function metrics(d, events, from, until = '9999') {
  const sig = events.filter((e) => e.t >= from && e.t <= until && e.src !== 'agent' && matches(d.space, e));
  const hours = sig.map((e) => new Date(e.t).getHours());
  const share = (pred) => (hours.length ? hours.filter(pred).length / hours.length : 0);
  const days = [...new Set(sig.map((e) => localDay(e.t)))].sort();
  let streak = 0, best = 0, prev = null;
  for (const day of days) { streak = prev && (Date.parse(day) - Date.parse(prev)) / 86400000 === 1 ? streak + 1 : 1; best = Math.max(best, streak); prev = day; }
  const times = sig.map((e) => Date.parse(e.t)).sort((a, b) => a - b), sessions = [];
  for (const t of times) { const s = sessions.at(-1); if (s && t - s.end <= SESSION_GAP) s.end = t; else sessions.push({ start: t, end: t }); }
  const avgSession = sessions.length ? sessions.reduce((a, s) => a + (s.end - s.start), 0) / sessions.length / 60000 : 0;
  let typed = 0, agent = 0, tokens = 0; const langs = new Set(), commitDays = new Set(), serverDays = new Set();
  for (const e of sig) {
    if (e.src === 'editor' && e.kind === 'edit') typed += (e.added || 0) + (e.removed || 0) || 1;
    if (e.src === 'claude-code' && e.kind === 'PostToolUse') agent += (e.added || 0) + (e.removed || 0);
    if (e.kind === 'tokens') tokens += e.tokens || 0;
    if (e.src === 'git') commitDays.add(localDay(e.t));
    const ext = e.file && extname(e.file).slice(1).toLowerCase(); if (ext && LANGS.has(ext)) langs.add(ext);
  }
  for (const e of events) if (e.kind === 'devserver' && e.t >= from && e.t <= until && (d.kind === 'starter' || e.repo === d.space.root)) serverDays.add(localDay(e.t));
  const activeHours = Math.max(1 / 60, sessions.reduce((a, s) => a + (s.end - s.start), 0) / 3600000);
  return {
    night: share((h) => h >= 22 || h < 5), early: share((h) => h >= 5 && h < 9),
    weekend: days.length ? days.filter((x) => [0, 6].includes(new Date(`${x}T12:00:00`).getDay())).length / days.length : 0,
    activeDays: days.length, streak: best, sessions: sessions.length, avgSession,
    commitDayShare: days.length ? commitDays.size / days.length : 0, typedShare: typed + agent ? typed / (typed + agent) : 0,
    agentShare: typed + agent ? agent / (typed + agent) : 0, output: typed + agent, languages: langs.size,
    serverDayShare: days.length ? serverDays.size / days.length : 0, tokensPerHour: tokens / activeHours,
  };
}

// The scoped catalog. strength = how strongly the pattern shows (1 = exactly at the threshold).
export const CATALOG = {
  'Night Owl': { why: '40%+ of activity between 10pm and 5am', s: (m) => m.night / 0.4 },
  'Early Bird': { why: '40%+ of activity between 5am and 9am', s: (m) => m.early / 0.4 },
  'Weekend Warrior': { why: '35%+ of active days on weekends', s: (m) => (m.activeDays >= 4 ? m.weekend / 0.35 : 0) },
  Relentless: { why: 'a streak of 7+ active days', s: (m) => m.streak / 7 },
  'Deep Diver': { why: 'sessions averaging 90+ minutes', s: (m) => m.avgSession / 90 },
  Tinkerer: { why: 'short sessions, under 20 minutes on average', s: (m) => (m.sessions >= 5 && m.avgSession > 0 ? 20 / Math.max(m.avgSession, 1) : 0) },
  Committer: { why: 'commits on most active days', s: (m) => (m.activeDays >= 3 ? m.commitDayShare / 0.6 : 0) },
  Handcrafter: { why: '80%+ of output typed by hand', s: (m) => (m.output >= 50 ? m.typedShare / 0.8 : 0) },
  'Agent Whisperer': { why: '50%+ of output from agent edits', s: (m) => (m.output >= 50 ? m.agentShare / 0.5 : 0) },
  Polyglot: { why: '4+ languages touched', s: (m) => m.languages / 4 },
  'Always Running': { why: 'a dev server up on most active days', s: (m) => (m.activeDays >= 2 ? m.serverDayShare / 0.5 : 0) },
  Orchestrator: { why: 'heavy agent sessions (100k+ tokens per active hour)', s: (m) => m.tokensPerHour / 100000 },
};
export const ranked = (m) => Object.entries(CATALOG).map(([name, t]) => ({ name, strength: t.s(m) })).sort((a, b) => b.strength - a.strength || a.name.localeCompare(b.name));

// At hatch: the strongest pattern of the incubation, even if 30 minutes isn't enough to clear its threshold.
export const hatchTrait = (m) => ranked(m)[0].name;

// At evolution: add the strongest new qualifying trait while there's room, otherwise swap out the held trait that
// recent habits support least, but only for a stronger one. No change if habits haven't changed.
export function evolveTraits(held, m) {
  const r = ranked(m), strength = Object.fromEntries(r.map((x) => [x.name, x.strength]));
  const fresh = r.find((x) => x.strength >= 1 && !held.includes(x.name));
  if (!fresh) return { traits: held, change: null };
  if (held.length < MAX_TRAITS) return { traits: [...held, fresh.name], change: { added: fresh.name } };
  const weakest = [...held].sort((a, b) => (strength[a] ?? 0) - (strength[b] ?? 0))[0];
  if ((strength[weakest] ?? 0) >= fresh.strength) return { traits: held, change: null };
  return { traits: held.map((t) => (t === weakest ? fresh.name : t)), change: { added: fresh.name, replaced: weakest } };
}
