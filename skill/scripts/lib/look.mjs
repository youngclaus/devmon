// Terminal rendering of the shared art (art.mjs). Hatched creatures get their own sprites in phase 3.
import { eggGrid, devmonGrid, shownForm, HATCH_MINUTES } from './art.mjs';
import { spaceName } from './store.mjs';
export { eggGrid, HATCH_MINUTES };

const fg = (h) => `\x1b[38;2;${parseInt(h.slice(1, 3), 16)};${parseInt(h.slice(3, 5), 16)};${parseInt(h.slice(5, 7), 16)}m`;
const bg = (h) => fg(h).replace('[38', '[48');
// Without colour (Claude's replies): each pixel is two characters wide, shaded by its role, so outline, light,
// shadow, eyes and cracks all survive as plain text. Empty rows and columns are trimmed.
const SHADE = { o: '██', s: '▓▓', a: '▓▓', b: '▒▒', l: '░░', e: '  ', '.': '  ' };
export function shadedLines(grid) {
  const roles = grid.roles ?? grid.map((row) => row.map((c) => (c ? 'b' : '.')));
  const used = (r) => r.some((ch) => ch !== '.');
  const rows = roles.filter((r, y) => used(r) || (y > roles.findIndex(used) && y < roles.length - [...roles].reverse().findIndex(used) - 1));
  const cols = rows[0].map((_, x) => rows.some((r) => r[x] !== '.'));
  const [x0, x1] = [cols.indexOf(true), cols.lastIndexOf(true)];
  return rows.map((r) => r.slice(x0, x1 + 1).map((ch) => SHADE[ch] ?? '▒▒').join('').trimEnd());
}

// Two pixel rows per text row with the upper half-block, in colour (terminals).
export function spriteLines(grid, color) {
  if (!color) return shadedLines(grid);
  const lines = [];
  for (let y = 0; y < grid.length; y += 2) {
    let s = '';
    for (let x = 0; x < grid[0].length; x++) {
      let t = grid[y][x], b = grid[y + 1]?.[x] ?? null;
      if (!color && grid.holes?.has(`${x},${y}`)) t = null;      // cracks read as gaps without colour
      if (!color && grid.holes?.has(`${x},${y + 1}`)) b = null;
      if (!color) s += !t && !b ? ' ' : t && b ? '█' : t ? '▀' : '▄';
      else s += !t && !b ? ' ' : t && !b ? `${fg(t)}▀\x1b[0m` : !t && b ? `${fg(b)}▄\x1b[0m` : `${fg(t)}${bg(b)}▀\x1b[0m`;
    }
    lines.push(s);
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines;
}

export function eggCard(d, color) {
  const B = (s) => (color ? `\x1b[1m${s}\x1b[0m` : s), D = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
  const m = Math.min(d.minutes, HATCH_MINUTES), filled = Math.round((m / HATCH_MINUTES) * 15);
  const info = [
    `${B(`Egg ${d.eggNumber}`)}  ${D(d.kind === 'starter' ? 'starter egg' : `${d.space.type} egg`)}`,
    D(`Space: ${spaceName(d)}`),
    `${'▰'.repeat(filled)}${'▱'.repeat(15 - filled)}  ${m}/${HATCH_MINUTES} active min`,
    d.status === 'hatching' ? B('Hatching…')
                            : D(`Hatches after ${HATCH_MINUTES} active minutes in its space.`),
  ];
  return compose(spriteLines(eggGrid(d.seed, d.minutes, d.tint), color), info);
}

export const xpBar = (d, n = 15) => { const f = d.xpNext ? Math.round(((d.xpInto || 0) / d.xpNext) * n) : 0; return '▰'.repeat(f) + '▱'.repeat(n - f); };
export const statLine = (d) => (d.stats ? `HP ${d.stats.hp} · ATK ${d.stats.atk} · DF ${d.stats.df} · SPD ${d.stats.spd}` : null);
export function hatchedCard(d, color) {
  const B = (s) => (color ? `\x1b[1m${s}\x1b[0m` : s), D = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
  const form = shownForm(d), older = d.formShown && d.formShown !== (d.stage ?? 1);
  const info = [`${B(d.name || `Unnamed (Egg ${d.eggNumber})`)}  Lv.${d.level ?? 1}  ${D(`stage ${d.stage ?? 1}${older ? `, showing stage ${d.formShown}` : ''}${d.evolving ? ', evolving…' : ''}`)}`,
    form ? form.type : D('creature design pending'),
    ...(d.traits?.length ? [D(`Traits: ${d.traits.join(', ')}`)] : []),
    D(`Space: ${spaceName(d)}`),
    d.xpNext ? `${xpBar(d)}  ${d.xpInto}/${d.xpNext} XP to Lv.${(d.level ?? 1) + 1}` : D(`Hatched from Egg ${d.eggNumber}`),
    statLine(d) ?? D(`${Math.max(0, (d.minutes || 0) - HATCH_MINUTES)} min carried into leveling`)];
  return compose(spriteLines(devmonGrid(d), color), info);
}
export const card = (d, color) => (d.status === 'hatched' ? hatchedCard(d, color) : eggCard(d, color));

// Info beside the art when it fits the terminal (or ~100 columns for Claude's replies), otherwise below it.
function compose(sprite, info) {
  const visible = (l) => l.replace(/\x1b\[[\d;]*m/g, '').length;
  const width = Math.max(...sprite.map(visible)), infoWidth = Math.max(0, ...info.map(visible));
  if (2 + width + 3 + infoWidth > (process.stdout.columns || 100)) return [...sprite.map((l) => `  ${l}`), '', ...info.map((l) => `  ${l}`)].join('\n');
  const rows = Math.max(sprite.length, info.length), off = Math.max(0, Math.floor((sprite.length - info.length) / 2));
  return Array.from({ length: rows }, (_, i) => {
    const s = sprite[i] ?? '', pad = ' '.repeat(Math.max(0, width - s.replace(/\x1b\[[\d;]*m/g, '').length));
    return `  ${s}${pad}   ${info[i - off] ?? ''}`.trimEnd();
  }).join('\n');
}
