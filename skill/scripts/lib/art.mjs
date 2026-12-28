// Shared art, used by the terminal (look.mjs) and the editor panel (copied into the extension at build).
// Pure functions only: no Node imports, so the same file runs in the webview.
const EGG = ['........', '........', '.....bbb', '....bbbb', '...bbbbb', '...bbbbb', '..bbbbbb', '..bbbbbb',
             '..bbbbbb', '..bbbbbb', '..bbbbbb', '...bbbbb', '...bbbbb', '....bbbb', '........', '........'];
const CRACK = [[4, 7], [5, 6], [6, 7], [7, 8], [8, 7], [9, 6], [10, 7], [11, 6]]; // left half at 10 min, all at 20
export const HATCH_MINUTES = 30;

export function rng(seed) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function hsl(h, s, l) {
  s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l));
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
export function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})/i.exec(hex || ''); if (!m) return null;
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return [(h + 360) % 360, s, l];
}

// Colours: a theme tint (captured at egg creation) sets the hue; the seed varies it so devmons on one surface differ.
// `display` is the light/dark theme of wherever it's being shown, so it always reads well.
export function palette(seed, tint, display = 'dark') {
  const accent = tint?.accent ? hexToHsl(tint.accent) : null;
  const own = !!tint?.own; // a colour chosen for this devmon (its app's, or one picked for the creature): stay close to it
  const h = accent ? (accent[0] + (own ? (seed % 9) - 4 : (seed % 31) - 15) + 360) % 360 : seed % 360;
  const s = accent ? Math.max(own ? 0.12 : 0.35, Math.min(0.75, accent[1])) : 0.45;
  const second = tint?.spot ? hexToHsl(tint.spot) : null;
  const j = (((seed >>> 8) % 9) - 4) / 100; // small seeded lightness shift
  const light = display === 'light';
  return {
    outline: hsl(h, 0.35, light ? 0.18 : 0.1),
    base: hsl(h, s, (light ? 0.64 : 0.74) + j),
    light: hsl(h, s + 0.05, (light ? 0.8 : 0.9) + j),
    shadow: hsl(h, s - 0.1, (light ? 0.47 : 0.57) + j),
    spot: second ? hsl(second[0], Math.max(0.5, Math.min(0.9, second[1])), light ? 0.48 : Math.max(0.5, Math.min(0.66, second[2]))) : hsl((h + 150) % 360, 0.55, light ? 0.48 : 0.56),
  };
}

export function eggGrid(seed, minutes, tint = null, display = 'dark') {
  const r = rng(seed), pal = palette(seed, tint, display);
  const kind = EGG.map((row) => [...row, ...[...row].reverse()]);
  const H = kind.length, W = kind[0].length;
  const filled = (x, y) => y >= 0 && y < H && x >= 0 && x < W && kind[y][x] !== '.';
  const grid = kind.map((row, y) => row.map((k, x) => {
    if (k === '.') return [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dx, dy]) => filled(x + dx, y + dy)) ? pal.outline : null;
    if (!filled(x, y - 1) || !filled(x - 1, y)) return pal.light;
    if (!filled(x, y + 1) || !filled(x + 1, y)) return pal.shadow;
    return pal.base;
  }));
  for (let i = 0; i < 5; i++) { // seeded speckles, unique per egg
    const x = 3 + Math.floor(r() * 10), y = 4 + Math.floor(r() * 8);
    if (grid[y][x] === pal.base) grid[y][x] = pal.spot;
  }
  const crackLen = minutes >= 20 ? CRACK.length : minutes >= 10 ? CRACK.length / 2 : 0;
  grid.holes = new Set();
  for (const [x, y] of CRACK.slice(0, crackLen)) { grid[y][x] = pal.outline; grid.holes.add(`${x},${y}`); }
  const role = { [pal.outline]: 'o', [pal.base]: 'b', [pal.light]: 'l', [pal.shadow]: 's', [pal.spot]: 'a' };
  grid.roles = grid.map((row, y) => row.map((c, x) => (grid.holes.has(`${x},${y}`) ? 'e' : c ? role[c] ?? 'b' : '.')));
  return grid;
}

// Creatures: Claude designs a 16x16 grid painted in roles; colours come from the tint captured at hatch.
// Roles: . empty, o outline, b body, l highlight, s shadow, a accent markings, e eye.
export const ROLES = '.oblsae';
export function creatureGrid(creature, seed, display = 'dark') {
  const pal = palette(seed, creature.tint, display);
  const eye = hsl(hexToHsl(pal.outline)?.[0] ?? 0, 0.4, display === 'light' ? 0.08 : 0.06);
  const map = { o: pal.outline, b: pal.base, l: pal.light, s: pal.shadow, a: pal.spot, e: eye };
  const grid = creature.grid.map((row) => [...row].map((ch) => map[ch] ?? null));
  grid.holes = new Set(); // eyes read as gaps when there's no colour
  creature.grid.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === 'e') grid.holes.add(`${x},${y}`); }));
  grid.roles = creature.grid.map((row) => [...row]);
  return grid;
}
// The form being shown: the one picked with /devmon form, else the newest.
export const shownForm = (d) => d.forms?.find((f) => f.stage === d.formShown) ?? d.creature;
// The art for any devmon: an egg until it has a creature.
export function devmonGrid(d, display = 'dark') {
  const form = shownForm(d);
  if (form?.grid) return creatureGrid(form, d.seed, display);
  return eggGrid(d.seed, d.status === 'egg' ? d.minutes || 0 : HATCH_MINUTES, d.tint, display);
}

// Offline name ideas (the editor's "Name it" box). Claude names devmons too; these are just a seeded start.
const STARTS = { Electric: ['Volt', 'Zap', 'Jolt', 'Amp', 'Flick'], Grass: ['Sprig', 'Moss', 'Fern', 'Bram', 'Leaf'],
  Steel: ['Clank', 'Rivet', 'Bolt', 'Gear', 'Forge'], Water: ['Drip', 'Tide', 'Ripp', 'Brook', 'Mist'],
  Fire: ['Ember', 'Cind', 'Blaz', 'Pyra', 'Scorch'], Psychic: ['Mynd', 'Orbi', 'Lumo', 'Cogi', 'Iris'],
  Rock: ['Pebb', 'Grav', 'Shale', 'Crag', 'Flint'], Ghost: ['Wisp', 'Shade', 'Hush', 'Gloom', 'Murk'],
  Fairy: ['Twink', 'Pixi', 'Glim', 'Dew', 'Shimm'], Normal: ['Bix', 'Nub', 'Pip', 'Tuck', 'Moxi'] };
const ENDS = ['paw', 'kit', 'ling', 'o', 'ix', 'by', 'ra', 'let', 'zy', 'on'];
export function suggestName(seed, element, taken = []) {
  const starts = STARTS[element] || STARTS.Normal;
  for (let i = 0; i < 50; i++) {
    const name = starts[(seed + i) % starts.length] + ENDS[((seed >>> 4) + i * 7) % ENDS.length];
    if (!taken.map((t) => t?.toLowerCase()).includes(name.toLowerCase())) return name;
  }
  return `Mon${seed % 1000}`;
}
