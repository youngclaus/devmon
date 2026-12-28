// Growing a creature onto a bigger canvas without losing its look. Claude draws best on small grids and edits well, so
// evolutions start from the current form scaled cleanly to the new size (a "base" Claude edits), and every evolved
// grid gets a finishing pass that closes the outline and adds rim light and shadow where Claude left plain body.
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const filled = (g, x, y) => g[y]?.[x] !== undefined && g[y][x] !== '.';

// Nearest-neighbour scale, then make the outline exactly the shape's edge (scaling leaves it doubled in places).
export function scaleForm(grid, N) {
  const P = grid.length, g = [];
  for (let y = 0; y < N; y++) { let r = ''; for (let x = 0; x < N; x++) r += grid[Math.floor((y * P) / N)][Math.floor((x * P) / N)]; g.push([...r]); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { // keep a 1-pixel empty border; eyes are placed below
    if ((x === 0 || y === 0 || x === N - 1 || y === N - 1) && g[y][x] !== '.') g[y][x] = '.';
    if (g[y][x] === 'e') g[y][x] = 'b';
  }
  const k = Math.max(1, Math.floor(N / 16)); // every eye the same size: 1 pixel up to 24, 2x2 at 32
  grid.forEach((row, sy) => [...row].forEach((ch, sx) => {
    if (ch !== 'e') return;
    const cx = Math.round(((sx + 0.5) * N) / P - k / 2), cy = Math.round(((sy + 0.5) * N) / P - k / 2);
    for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) if (g[cy + dy]?.[cx + dx] !== undefined && g[cy + dy][cx + dx] !== '.') g[cy + dy][cx + dx] = 'e';
  }));
  return finish(g.map((r) => r.join('')), { thin: true });
}

// The finishing pass. Edge pixels become outline; with `thin`, outline pixels that no longer touch the outside become
// body (scaling doubles outlines). Then rim light and shadow on plain body pixels just inside the outline.
export function finish(grid, { thin = false } = {}) {
  const g = grid.map((r) => [...r]), N = g.length;
  const edge = (x, y) => N4.some(([dx, dy]) => !filled(g, x + dx, y + dy));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!filled(g, x, y)) continue;
    if (edge(x, y) && g[y][x] !== 'e') g[y][x] = 'o';
    else if (thin && g[y][x] === 'o' && !edge(x, y) && N4.filter(([dx, dy]) => g[y + dy]?.[x + dx] === 'o').length >= 2) g[y][x] = 'b';
  }
  const out = g.map((r) => [...r]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (g[y][x] !== 'b') continue;
    const up = g[y - 1]?.[x] === 'o', down = g[y + 1]?.[x] === 'o'; // light from above: top edges light, bottom edges shade
    if (up && !down) out[y][x] = 'l'; else if (down && !up) out[y][x] = 's';      // never stripes down the sides
  }
  return out.map((r) => r.join(''));
}

// How much an edit changed the base: share of pixels (within either shape) whose role differs.
export function changedFrom(base, next) {
  let diff = 0, union = 0;
  for (let y = 0; y < base.length; y++) for (let x = 0; x < base.length; x++) {
    const a = base[y][x], b = next[y]?.[x];
    if (a !== '.' || b !== '.') { union++; if (a !== b) diff++; }
  }
  return union ? diff / union : 0;
}
