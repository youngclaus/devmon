// State (devmons, eggs) and the append-only event log. Events hold counts and paths only, never code.
import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, DATA_DIR } from './paths.mjs';

export function fnv1a(s) { let h = 0x811c9dc5; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; }

export const readJSON = (f, fallback = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };
export function writeJSON(f, data) { // atomic: never leaves a half-written file
  mkdirSync(join(f, '..'), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, f);
}

export const loadState = () => readJSON(P.state);
export const saveState = (s) => writeJSON(P.state, s);

// generation goes up with every /devmon reset, so a fresh Egg 0 never repeats an old one.
export function newState(username, usernameSource, generation = 0) {
  return { version: 1, username, usernameSource, generation, createdAt: new Date().toISOString(), activeId: null, nextEggNumber: 0, devmons: [] };
}

// Eggs are numbered by creation order and numbers are never reused.
export function addEgg(state, kind, space) {
  const n = state.nextEggNumber++;
  const d = { id: `d${n}`, eggNumber: n, kind, space, status: 'egg', name: null, minutes: 0,
              // the egg number keeps a new egg in a space from ever repeating a stashed devmon there
              seed: fnv1a(`${state.username.toLowerCase()}|${space.key}|${n}${state.generation ? `|g${state.generation}` : ''}`), createdAt: new Date().toISOString(), hatchedAt: null };
  state.devmons.push(d);
  if (!state.activeId) state.activeId = d.id;
  return d;
}

export const displayName = (d) => (d.status !== 'hatched' ? `Egg ${d.eggNumber}` : d.name || `Unnamed (Egg ${d.eggNumber})`);
export const needsName = (s) => (s?.devmons ?? []).filter((d) => d.status === 'hatched' && !d.name);
// The starter's space is always shown as "Starter", whatever older installs stored as its label.
export const spaceName = (d) => (d.kind === 'starter' ? 'Starter' : d.space?.label ?? '');
export const activeDevmon = (s) => s?.devmons.find((d) => d.id === s.activeId) || null;

// Monthly JSONL files keep the log easy to rotate and fast to append.
// While paused (/devmon pause) nothing is recorded, not even the agent's heartbeat: the gap reads like sleep, so paused
// time can never count toward anything.
export function logEvent(e) {
  try {
    if (existsSync(P.paused)) return;
    mkdirSync(P.events, { recursive: true });
    const t = new Date();
    appendFileSync(join(P.events, `${t.toISOString().slice(0, 7)}.jsonl`), JSON.stringify({ t: t.toISOString(), ...e }) + '\n');
  } catch { /* tracking must never break the user's tools */ }
}

export function lastEvents() { // most recent event per source, scanning newest files first
  const out = {};
  if (!existsSync(P.events)) return out;
  for (const f of readdirSync(P.events).filter((x) => x.endsWith('.jsonl')).sort().reverse().slice(0, 2)) {
    for (const line of readFileSync(join(P.events, f), 'utf8').trim().split('\n').reverse()) {
      try { const e = JSON.parse(line); if (!out[e.src]) out[e.src] = e; } catch {}
    }
  }
  return out;
}

export function seenSpaces() { // repos and tools that have produced events, for doctor
  const repos = new Set(), tools = new Set();
  if (!existsSync(P.events)) return { repos, tools };
  for (const f of readdirSync(P.events).filter((x) => x.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(P.events, f), 'utf8').split('\n')) {
      if (!line) continue;
      try { const e = JSON.parse(line); if (e.repo) repos.add(e.repo); if (e.src === 'claude-code') tools.add('Claude Code'); } catch {}
    }
  }
  return { repos, tools };
}
export { DATA_DIR };
