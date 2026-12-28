// The colours a devmon gets from what it tracks: an app's own brand colour, or the main colour of its icon. Repos,
// folders and the starter get theirs from the design call (design.mjs), which picks what suits the creature.
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { OS } from './paths.mjs';
import { installedApps } from './apps.mjs';
import { hsl } from './art.mjs';

const APPS = { // bundle ID -> [main, second]; anything else is read from its icon
  'com.spotify.client': ['#1db954'], 'com.tinyspeck.slackmacgap': ['#611f69', '#ecb22e'], 'com.anthropic.claudefordesktop': ['#d97757', '#2f9e95'],
  'md.obsidian': ['#7c3aed'], 'com.google.Chrome': ['#4285f4', '#fbbc05'], 'com.apple.Safari': ['#1e9bf0', '#ff4b3e'], 'com.hnc.Discord': ['#5865f2'],
  'com.linear': ['#5e6ad2'], 'com.figma.Desktop': ['#a259ff', '#0acf83'], 'notion.id': ['#8b8680', '#e16259'], 'com.apple.Music': ['#fa243c'], 'com.apple.podcasts': ['#9933cc'],
  'com.apple.mail': ['#1d8cf8'], 'com.apple.Notes': ['#ffcc02'], 'com.postmanlabs.mac': ['#ff6c37'], 'com.openai.chat': ['#10a37f'], 'us.zoom.xos': ['#0b5cff'],
};

// Just enough PNG to read a small icon: 8-bit RGB or RGBA, no interlacing.
export function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  let at = 8, w = 0, h = 0, type = 0; const parts = [];
  while (at < buf.length) {
    const n = buf.readUInt32BE(at), kind = buf.toString('latin1', at + 4, at + 8), d = buf.subarray(at + 8, at + 8 + n);
    if (kind === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9]; if (d[8] !== 8 || ![2, 6].includes(type) || d[12]) return null; }
    if (kind === 'IDAT') parts.push(d); if (kind === 'IEND') break; at += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(parts)), k = type === 6 ? 4 : 3, row = w * k, out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const a = x >= k ? out[y * row + x - k] : 0, b = y ? out[(y - 1) * row + x] : 0, c = x >= k && y ? out[(y - 1) * row + x - k] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      out[y * row + x] = raw[y * (row + 1) + 1 + x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
    }
  }
  return { w, h, k, px: out };
}
// The colour an icon is mostly made of, ignoring white, black and grey. null when it has hardly any colour.
export function mainColor({ w, h, k, px }) {
  const bins = Array.from({ length: 24 }, () => ({ n: 0, x: 0, y: 0, s: 0, l: 0 })); let seen = 0, best = 0;
  for (let i = 0; i < w * h; i++) {
    if (k === 4 && px[i * k + 3] < 128) continue; seen++;
    const [r, g, b] = [0, 1, 2].map((j) => px[i * k + j] / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    if (d < 0.18) continue;
    const hue = ((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360, q = bins[Math.floor(hue / 15) % 24], a = (hue * Math.PI) / 180;
    q.n += d; q.x += d * Math.cos(a); q.y += d * Math.sin(a); q.s += d * (d / (1 - Math.abs(2 * l - 1) || 1)); q.l += d * l;
  }
  bins.forEach((q, i) => { if (q.n > bins[best].n) best = i; }); const q = bins[best];
  if (!seen || q.n < seen * 0.04) return null;
  return hsl(((Math.atan2(q.y, q.x) * 180) / Math.PI + 360) % 360, q.s / q.n, q.l / q.n);
}
function iconColor(path) { // macOS: read the app's icon file with the system's own tools; needs no permission
  if (OS !== 'darwin' || !path) return null;
  const run = (c, a) => execFileSync(c, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  let dir = null;
  try {
    const res = join(path, 'Contents', 'Resources'); let icon = null;
    try { const n = run('plutil', ['-extract', 'CFBundleIconFile', 'raw', '-o', '-', join(path, 'Contents', 'Info.plist')]); icon = [n, `${n}.icns`].map((x) => join(res, x)).find((x) => /\.icns$/.test(x) && existsSync(x)); } catch {}
    icon ??= readdirSync(res).filter((f) => f.endsWith('.icns')).map((f) => join(res, f))[0]; if (!icon) return null;
    dir = mkdtempSync(join(tmpdir(), 'devmon-')); const png = join(dir, 'i.png'); run('sips', ['-s', 'format', 'png', '-Z', '64', icon, '--out', png]);
    const p = readPng(readFileSync(png)); return p && mainColor(p);
  } catch { return null; } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}
// The tint for an app's egg or devmon, or null when nothing is known (the theme is used then).
export function appTint(space, apps = installedApps) {
  if (space?.type !== 'app') return null;
  const [accent, spot] = APPS[space.bundle] ?? [iconColor(apps().find((a) => a.bundle === space.bundle)?.path)];
  return accent ? { accent, ...(spot ? { spot } : {}), own: true, from: 'app', capturedAt: new Date().toISOString() } : null;
}
