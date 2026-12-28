#!/usr/bin/env node
// Designs one devmon's creature in the background, at hatch or when it evolves (started by the agent or the CLI).
// Usage: design-worker.mjs <devmon id>
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P } from './lib/paths.mjs';
import { loadState, saveState } from './lib/store.mjs';
import { withLock } from './lib/incubate.mjs';
import { design, designMove, designSignature, dueForDesign, retryDelay, jobFor } from './lib/design.mjs';
import { suggestName } from './lib/art.mjs';
import { appTint } from './lib/colors.mjs';
import { metrics, hatchTrait, evolveTraits, MAX_TRAITS } from './lib/traits.mjs';
import { readEvents } from './lib/level.mjs';

const id = process.argv[2];
const log = (m) => { try { mkdirSync(P.logs, { recursive: true }); appendFileSync(join(P.logs, 'design.log'), `${new Date().toISOString()} ${id} ${m}\n`); } catch {} };

// Claim the job under the lock, so the agent and the CLI never design the same devmon twice.
const claimed = withLock(() => {
  const s = loadState(), d = s?.devmons.find((x) => x.id === id);
  if (!d || !dueForDesign(d)) return null;
  d.design = { ...(d.design || {}), status: 'running', startedAt: new Date().toISOString() };
  saveState(s);
  return { s, d, job: jobFor(d) };
});
if (!claimed) process.exit(0);

try {
  if (claimed.job === 'move') {
    log(`inventing a move for Lv.${claimed.d.offer.level}`);
    const move = await designMove(claimed.s, claimed.d);
    withLock(() => {
      const s = loadState(), d = s?.devmons.find((x) => x.id === id);
      if (!d || jobFor(d) !== 'move' || d.offer?.level !== claimed.d.offer.level) return true; // replaced by a newer offer meanwhile
      const now = new Date().toISOString();
      d.moves ??= [];
      if (d.moves.filter((m) => !m.signature).length < 2) { // an empty slot fills on its own
        d.moves.push(move); d.offer = null;
        (d.history ??= []).push({ t: now, kind: 'learned', move: move.name, level: move.level });
      } else d.offer = { ...d.offer, status: 'ready', move, readyAt: now };
      d.design = { status: 'done', attempts: (d.design?.attempts || 0) + 1 };
      saveState(s);
      return true;
    });
    log(`move: ${move.name}`);
    process.exit(0);
  }
  if (claimed.job === 'signature') {
    log('reworking the signature move so it deals damage');
    const move = await designSignature(claimed.d);
    withLock(() => {
      const s = loadState(), d = s?.devmons.find((x) => x.id === id);
      if (!d || jobFor(d) !== 'signature') return true;
      const was = d.moves.find((m) => m.signature);
      d.moves = [move, ...d.moves.filter((m) => !m.signature)];
      (d.history ??= []).push({ t: new Date().toISOString(), kind: 'signatureReworked', from: was?.name, to: move.name });
      d.design = { status: 'done', attempts: (d.design?.attempts || 0) + 1 };
      saveState(s);
      return true;
    });
    log(`signature: ${move.name}`);
    process.exit(0);
  }
  log(claimed.job === 'evolve' ? `evolving to stage ${claimed.d.evolving.to}` : 'designing');
  const { creature, name, trait, signature, essence, colors, ctx } = await design(claimed.s, claimed.d);
  const events = readEvents();
  withLock(() => {
    const s = loadState(), d = s?.devmons.find((x) => x.id === id);
    if (!d || jobFor(d) !== claimed.job) return true;
    const now = new Date().toISOString();
    // its own colour (its app's, or the one just picked) for good; the theme only when neither is known
    const own = d.tint?.own ? d.tint : appTint(d.space) ?? (colors ? { ...colors, capturedAt: now } : null); if (own) d.tint = own;
    const tint = own ? own : d.kind === 'starter' ? null : ctx.themeAtHatch ? { surface: ctx.themeAtHatch.surface, theme: ctx.themeAtHatch.theme, kind: ctx.themeAtHatch.kind, accent: ctx.themeAtHatch.accent } : d.tint ?? null;
    const addTrait = (t) => { // starter traits come from the call: add while there's room, else replace the oldest
      if (!t || (d.traits || []).some((x) => x.toLowerCase() === t.toLowerCase())) return null;
      const held = d.traits || [];
      if (held.length < MAX_TRAITS) { d.traits = [...held, t]; return { added: t }; }
      d.traits = [...held.slice(1), t]; return { added: t, replaced: held[0] };
    };
    if (essence && !d.essence) d.essence = essence; // written once (at hatch, or at the first evolution for older devmons)
    if (claimed.job === 'hatch') {
      const taken = s.devmons.filter((x) => x.id !== id && x.name).map((x) => x.name.toLowerCase());
      d.creature = { ...creature, tint, designedAt: now, stage: 1 };
      d.forms = [{ ...d.creature }]; d.formShown = 1;
      d.name ||= taken.includes(name.toLowerCase()) ? suggestName(d.seed, d.space.element || 'Normal', taken) : name;
      if (d.status === 'hatching') { d.status = 'hatched'; d.hatchedAt = d.hatch?.at || now; d.level = 1; d.stage = 1; }
      if (!d.traits?.length) d.traits = [d.kind === 'starter' ? trait : hatchTrait(metrics(d, events, d.createdAt, d.hatch?.at || now))].filter(Boolean);
      d.moves = [signature, ...(d.moves || []).filter((m) => !m.signature)];
      (d.history ??= []).push({ t: now, kind: 'designed', type: creature.type, traits: d.traits });
    } else {
      const to = d.evolving.to, since = d.forms?.at(-1)?.designedAt || d.hatch?.at || d.createdAt;
      d.forms ??= [{ ...d.creature, stage: d.stage || 1 }];
      const form = { ...creature, tint, designedAt: now, stage: to };
      d.forms.push(form); d.creature = form; d.stage = to; d.formShown = to; d.evolving = null; // a new form is shown right away
      let change;
      if (d.kind === 'starter') change = addTrait(trait);
      else { const r = evolveTraits(d.traits || [], metrics(d, events, since, now)); d.traits = r.traits; change = r.change; }
      const was = d.moves?.find((m) => m.signature);
      d.moves = [signature, ...(d.moves || []).filter((m) => !m.signature)]; // the signature move evolves with the creature
      (d.history ??= []).push({ t: now, kind: 'evolved', stage: to, type: creature.type, traitChange: change, signature: { from: was?.name, to: signature.name } });
    }
    d.design = { status: 'done', attempts: (d.design?.attempts || 0) + 1 };
    saveState(s);
    return true;
  });
  log(`done: ${creature.type}`);
} catch (e) {
  withLock(() => {
    const s = loadState(), d = s?.devmons.find((x) => x.id === id);
    if (!d) return true;
    const attempts = (d.design?.attempts || 0) + 1;
    d.design = { status: 'retry', attempts, lastError: String(e.message).slice(0, 300), nextAt: new Date(Date.now() + retryDelay(attempts)).toISOString() };
    saveState(s);
    return true;
  });
  log(`failed: ${e.message}`);
}
