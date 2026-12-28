// One-line summary used by the Claude Code status line (and its preview). Reads saved state only: it must be instant.
import { HATCH, inside } from './incubate.mjs';

const C = (on) => ({ b: (s) => (on ? `\x1b[1m${s}\x1b[22m` : s), d: (s) => (on ? `\x1b[2m${s}\x1b[22m` : s),
                     y: (s) => (on ? `\x1b[33m${s}\x1b[39m` : s), g: (s) => (on ? `\x1b[32m${s}\x1b[39m` : s) });
const live = (d) => d.lastSignalAt && Date.now() - Date.parse(d.lastSignalAt) < 5 * 60000;
const bar = (m, n = 8) => { const f = Math.round((Math.min(m, HATCH) / HATCH) * n); return '▰'.repeat(f) + '▱'.repeat(n - f); };

function piece(d, c, short) {
  if (d.status === 'hatching') return short ? `Egg ${d.eggNumber} hatching` : `🐣 ${c.b(`Egg ${d.eggNumber} is hatching…`)}`;
  if (d.status === 'egg') return short ? `Egg ${d.eggNumber} ${Math.min(d.minutes, HATCH)}/${HATCH}`
    : `🥚 ${c.b(`Egg ${d.eggNumber}`)} ${c.y(bar(d.minutes))} ${Math.min(d.minutes, HATCH)}/${HATCH}${live(d) ? c.g(' ●') : ''}`;
  if (!d.name) return short ? `Egg ${d.eggNumber} hatched` : `🐣 ${c.b(`Egg ${d.eggNumber} hatched!`)} ${c.d('Run /devmon to meet it')}`;
  const xp = d.xpNext ? ` ${c.y(bar(d.xpInto / d.xpNext * 30, 6))}` : '';
  return short ? `${d.name} Lv.${d.level ?? 1}` : `${c.b(d.name)} Lv.${d.level ?? 1}${xp}${live(d) ? c.g(' ●') : ''}`;
}

export function statusText(s, cwd, color = true, paused = false) {
  const c = C(color);
  if (paused) return c.d('⏸ devmon paused (/devmon resume)');
  if (!s?.devmons?.length) return c.d('devmon: run /devmon setup');
  const active = s.devmons.find((d) => d.id === s.activeId);
  const here = s.devmons.find((d) => d.id !== s.activeId && d.space.type === 'repo' && inside(cwd, d.space.root));
  return [active && piece(active, c, false), here && c.d(`· here: ${piece(here, c, true)}`)].filter(Boolean).join(' ');
}
