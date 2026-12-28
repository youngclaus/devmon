// Moves: one signature move (made at hatch, evolves with the creature) and two swappable slots, all invented by Claude
// for that devmon. Mechanics come from a closed set of building blocks priced by one cost formula, so any invented move
// stays balanced: its cost must fit the power budget of the level it was offered at.
export const KINDS = ['hit', 'shield', 'heal', 'boost', 'hinder'];
export const STATUSES = { // dev-themed conditions; good ones target yourself, bad ones the opponent
  Stalled: { target: 'foe', cost: 30, turns: 2, about: 'may skip its turn (30%)' },
  Burnout: { target: 'foe', cost: 25, turns: 3, about: 'loses 6% of max HP each turn' },
  Focused: { target: 'self', cost: 15, turns: 3, about: 'critical hits 20% more likely' },
  Flow: { target: 'self', cost: 25, turns: 2, about: 'may take an extra action (25%)' },
};
export const budget = (level, signature = false) => Math.round((40 + 1.2 * level) * (signature ? 1.2 : 1));
export const OFFER_EVERY = 5;

const avgHits = (h) => (Array.isArray(h) ? (h[0] + h[1]) / 2 : 1);
export function cost(m) {
  let c = 0;
  if (m.kind === 'hit') c = m.power * avgHits(m.hits) ** 0.9 * (m.accuracy / 100) * (m.priority ? 1.3 : 1) * (1 - (m.recoil || 0) / 150);
  if (m.kind === 'shield') c = m.power * 0.9 * (m.turns || 1) ** 0.7;
  if (m.kind === 'heal') c = m.power * 1.6;
  if (m.kind === 'boost' || m.kind === 'hinder') c = 25 * m.power * (m.turns || 1) ** 0.6;
  if (m.status) c += (m.status.chance / 100) * STATUSES[m.status.name].cost;
  return Math.round(c);
}

export function validateMove(m, level, signature = false, taken = []) {
  const errs = [], B = budget(level, signature);
  if (!m || typeof m !== 'object') return ['move is missing'];
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '\-]{1,23}$/u.test(String(m.name || '').trim())) errs.push('move name must be 2-24 letters, numbers, spaces, hyphens or apostrophes');
  if (taken.some((t) => t.toLowerCase() === String(m.name || '').trim().toLowerCase())) errs.push(`move name "${m.name}" is already used`);
  if (!KINDS.includes(m.kind)) return [...errs, `kind must be one of ${KINDS.join(', ')}`];
  if (signature && m.kind !== 'hit') errs.push('a signature move must deal damage: make it a "hit" (it can still carry a status or other effect)');
  if (!['atk', 'df', 'spd', 'hp'].includes(m.stat)) errs.push('stat must be atk, df, spd or hp');
  const range = { hit: [10, 120], shield: [10, 80], heal: [5, 50], boost: [1, 2], hinder: [1, 2] }[m.kind];
  if (!(m.power >= range[0] && m.power <= range[1])) errs.push(`power for a ${m.kind} must be ${range[0]}-${range[1]}`);
  if (!(m.accuracy >= 50 && m.accuracy <= 100)) errs.push('accuracy must be 50-100');
  if (![0, 1].includes(m.priority ?? 0)) errs.push('priority must be 0 or 1');
  if (m.hits !== undefined && m.hits !== 1 && !(Array.isArray(m.hits) && m.kind === 'hit' && m.hits[0] >= 2 && m.hits[1] <= 5 && m.hits[0] <= m.hits[1])) errs.push('hits must be 1, or [min, max] between 2 and 5 for a hit');
  if (m.recoil && (m.kind !== 'hit' || m.recoil > 40 || m.recoil < 0)) errs.push('recoil is 0-40 and only for hits');
  if (m.turns !== undefined && !(m.turns >= 1 && m.turns <= 3)) errs.push('turns must be 1-3');
  if (m.status) {
    const s = STATUSES[m.status.name];
    if (!s) errs.push(`status must be one of ${Object.keys(STATUSES).join(', ')}`);
    else if (!(m.status.chance >= 10 && m.status.chance <= 100)) errs.push('status chance must be 10-100');
  }
  if (!errs.length) {
    const c = cost(m);
    if (c > B * 1.05) errs.push(`too strong: costs ${c}, budget is ${B}`);
    if (c < B * 0.6) errs.push(`too weak: costs ${c}; aim for about ${B}`);
  }
  return errs;
}
export const cleanMove = (m, level, signature = false) => ({
  name: m.name.trim(), description: String(m.description || '').trim().slice(0, 140), kind: m.kind, stat: m.stat,
  power: m.power, accuracy: m.accuracy, priority: m.priority ? 1 : 0, hits: m.hits ?? 1, recoil: m.recoil || 0, turns: m.turns ?? 1,
  status: m.status ? { name: m.status.name, chance: m.status.chance, target: STATUSES[m.status.name].target } : null,
  level, signature, cost: cost(m),
});

// The rules, written once for every prompt that asks Claude for a move.
export function moveRules(level, signature = false) {
  return `A move is JSON: {"name": "<original, 2-24 chars>", "description": "<one short sentence>", "kind": "hit|shield|heal|boost|hinder", "stat": "atk|df|spd|hp" (the stat it scales with), "power": <number>, "accuracy": <50-100>, "priority": <0 or 1>, "hits": <1 or [min,max] up to 5, hits only>, "recoil": <0-40, % of damage dealt, hits only>, "turns": <1-3, shield/boost/hinder>, "status": null or {"name": "Stalled|Burnout|Focused|Flow", "chance": <10-100>}}.
Power ranges: hit 10-120 (damage), shield 10-80 (% damage blocked), heal 5-50 (% of max HP), boost/hinder 1-2 (stat stages, raise own or lower foe's).
Statuses: ${Object.entries(STATUSES).map(([n, s]) => `${n} (on the ${s.target === 'self' ? 'user' : 'opponent'}: ${s.about})`).join('; ')}.
Cost formula: hit = power x avgHits^0.9 x accuracy/100 x (1.3 if priority) x (1 - recoil/150); shield = power x 0.9 x turns^0.7; heal = power x 1.6; boost/hinder = 25 x power x turns^0.6; plus status chance/100 x (Stalled 30, Burnout 25, Focused 15, Flow 25).
${signature ? 'A signature move must deal damage: its kind is "hit" (it can still carry a status). ' : ''}Its cost must land between ${Math.round(budget(level, signature) * 0.6)} and ${Math.round(budget(level, signature) * 1.05)} (budget ${budget(level, signature)}${signature ? ', a signature move' : ''}). Never name it after a move, attack or ability from an existing game or franchise.`;
}
export const describeMove = (m) => {
  const parts = [m.kind];
  if (m.kind === 'hit') parts.push(`power ${m.power}${Array.isArray(m.hits) ? ` x${m.hits[0]}-${m.hits[1]}` : ''}`, `${m.accuracy}%`);
  if (m.kind === 'shield') parts.push(`blocks ${m.power}%`, `${m.turns} turn${m.turns > 1 ? 's' : ''}`);
  if (m.kind === 'heal') parts.push(`heals ${m.power}%`);
  if (m.kind === 'boost' || m.kind === 'hinder') parts.push(`${m.kind === 'boost' ? '+' : '-'}${m.power} ${m.stat.toUpperCase()}`, `${m.turns} turn${m.turns > 1 ? 's' : ''}`);
  if (m.priority) parts.push('strikes first');
  if (m.recoil) parts.push(`${m.recoil}% recoil`);
  if (m.status) parts.push(`${m.status.chance}% ${m.status.name}`);
  return parts.join(' · ');
};
