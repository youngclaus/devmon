// Devmons that came as files (their format is in extension/media/gifts.js). Here they join the state as real devmons, so
// everything else treats them like one that hatched. The first devmon someone gets is their starter.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DATA_DIR } from './paths.mjs';
import { addEgg, readJSON } from './store.mjs';
import { readEvents } from './level.mjs';
import { minutesByDay } from './incubate.mjs';
import { budget, cleanMove } from './moves.mjs';

const G = createRequire(import.meta.url)('../../extension/media/gifts.js');
const files = () => G.creatures(DATA_DIR).map((f) => G.read(DATA_DIR, f)).filter(Boolean);
const saved = (c) => { G.edit(DATA_DIR, c.id, () => {}); return readJSON(G.saveOf(DATA_DIR, c.id)) ?? G.fresh(Date.now(), true); }; // makes one if it's missing
export const waiting = (s) => files().filter((c) => !s?.devmons.some((d) => d.file === c.id)).map((c) => c.name);
export const restart = () => { for (const c of files()) G.edit(DATA_DIR, c.id, (x) => { const { starter } = x; for (const k of Object.keys(x)) delete x[k]; Object.assign(x, G.fresh(Date.now(), starter)); }); };

const formOf = (d, stage, t) => ({ ...d.ready[stage - 1], tint: d.tint, designedAt: t, stage });
const signature = (d, m) => cleanMove({ name: m.name, description: m.description ?? m.about, kind: 'hit', stat: 'atk', power: Math.min(120, budget(d.level, true)), accuracy: 100 }, d.level, true);

// Adds the ones that aren't in the state yet, and redraws any whose file changed. Returns how many it touched.
export function adopt(s, ck) {
  let n = 0;
  for (const c of files()) {
    const had = s.devmons.find((d) => d.file === c.id);
    if (had) {
      if (JSON.stringify(had.ready) === JSON.stringify(c.forms)) continue;
      had.ready = c.forms; had.forms = had.forms.map((f) => ({ ...f, ...c.forms[f.stage - 1] })); had.creature = had.forms.at(-1); n++; continue;
    }
    const save = saved(c), starter = save.starter !== false, active = s.activeId ?? null, from = save.startedAt > s.createdAt ? save.startedAt : s.createdAt; // before setup, the editor counted
    const d = addEgg(s, starter ? 'starter' : 'scoped', starter ? { type: 'broad', key: 'starter', label: 'Starter' } : { type: 'broad', key: `file:${c.id}`, label: c.from || 'Every project' });
    const log = minutesByDay(readEvents(), from), daily = { ...log.daily }, breadth = {}, at = save.startedAt;
    for (const [day, x] of Object.entries(save.days)) { if (x.min) daily[day] = (daily[day] || 0) + Math.round(x.min); if (G.breadthOf(x)) breadth[day] = G.breadthOf(x); }
    Object.assign(d, { file: c.id, name: c.name, ...(c.from ? { from: c.from } : {}), seed: c.seed, status: 'hatched', createdAt: at, hatchedAt: at, hatch: { at, surface: 'file' }, start: c.start, ready: c.forms,
      daily, breadth, minutes: Object.values(daily).reduce((a, b) => a + b, 0), lastSignalAt: save.lastAt ? new Date(save.lastAt).toISOString() : null, tint: { accent: c.tint }, level: 1, stage: 1, formShown: 1, traits: [c.trait],
      history: [{ t: at, kind: 'designed', type: c.forms[0].type, traits: [c.trait] }] });
    d.creature = formOf(d, 1, at); d.forms = [{ ...d.creature }]; d.moves = [signature(d, c.move)];
    if (log.last !== null) ck.trackers[d.id] = { last: log.last, ended: log.ended };
    const file = join(DATA_DIR, 'gifts', 'active.json'), picked = readJSON(file); // it was the active one in the editor: still is
    if (picked?.id === `gift-${c.id}`) { if ((picked.over ?? null) === active) s.activeId = d.id; rmSync(file, { force: true }); }
    n++;
  }
  return n;
}

// Its next form, which came with the file. The signature move grows with it.
export function grow(d) {
  const to = d.stage + 1, t = new Date().toISOString(); if (!d.ready[to - 1]) return false;
  const form = formOf(d, to, t), was = d.moves.find((m) => m.signature);
  d.forms.push(form); d.creature = form; d.stage = to; d.formShown = to; d.evolving = null;
  if (was) d.moves = [signature(d, was), ...d.moves.filter((m) => !m.signature)];
  d.history.push({ t, kind: 'evolved', stage: to, type: form.type }); return true;
}
