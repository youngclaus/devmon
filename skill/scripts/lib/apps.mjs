// Apps devmon can track: found automatically by scanning the Applications folders for app bundles and reading each
// one's name and bundle ID (macOS). Any of them can get a devmon; the agent then counts keystrokes while that app is in
// front (never content, never which other apps you use).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { OS, HOME, P } from './paths.mjs';
import { readJSON, writeJSON } from './store.mjs';

export const APP_DIRS = process.env.DEVMON_APP_DIRS ? process.env.DEVMON_APP_DIRS.split(':') // tests only
  : ['/Applications', '/Applications/Utilities', join(HOME, 'Applications')];
const CACHE = join(P.ide, '..', 'apps.json'); // ~/.devmon/apps.json: path -> { mtime, bundle, name }
// Apps tracked before discovery existed keep their original key, so their devmons and history carry on.
const LEGACY = { 'com.anthropic.claudefordesktop': 'claude-desktop' };
export const FEATURED = ['com.anthropic.claudefordesktop']; // shown in /devmon spaces when installed
export const appKey = (bundle) => `app:${LEGACY[bundle] ?? bundle}`;
export const bundleOfKey = (key) => { const id = key.replace(/^app:/, ''); return Object.entries(LEGACY).find(([, v]) => v === id)?.[0] ?? id; };
const LABELS = { 'com.anthropic.claudefordesktop': 'Claude Desktop' }; // where an app's own name is too generic
export const appSpace = (app) => ({ type: 'app', key: appKey(app.bundle), label: LABELS[app.bundle] ?? app.name, bundle: app.bundle, element: 'Fairy' });

// Info.plist: XML is read directly; binary plists go through macOS's own plutil.
export function parsePlist(text) {
  const get = (k) => new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(text)?.[1] ?? null;
  return { bundle: get('CFBundleIdentifier'), name: get('CFBundleDisplayName') || get('CFBundleName') };
}
function readInfo(app) {
  const plist = join(app, 'Contents', 'Info.plist');
  if (!existsSync(plist)) return null;
  let text = readFileSync(plist).toString('utf8');
  if (!text.includes('<plist')) { // binary
    if (OS !== 'darwin') return null;
    try { text = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }); } catch { return null; }
  }
  const info = parsePlist(text);
  return info.bundle ? { bundle: info.bundle, name: info.name || basename(app, '.app') } : null;
}

// Every installed app with a bundle ID, by name. Cached by modification time, so after the first scan it's instant.
export function installedApps(dirs = APP_DIRS) {
  const cache = readJSON(CACHE, {}), seen = {}, out = [];
  for (const dir of dirs) {
    let entries = []; try { entries = readdirSync(dir); } catch { continue; }
    for (const e of entries) {
      if (!e.endsWith('.app')) continue;
      const path = join(dir, e);
      let mtime; try { mtime = statSync(path).mtimeMs; } catch { continue; }
      const hit = cache[path]?.mtime === mtime ? cache[path] : { mtime, ...(readInfo(path) ?? {}) };
      seen[path] = hit;
      if (hit.bundle && !out.some((a) => a.bundle === hit.bundle)) out.push({ bundle: hit.bundle, name: hit.name, path });
    }
  }
  try { if (JSON.stringify(seen) !== JSON.stringify(cache)) writeJSON(CACHE, seen); } catch {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Find an app by what the user typed: its name (exact, then prefix, then contains) or its bundle ID.
export function findApp(query, apps = installedApps()) {
  const q = String(query || '').trim().toLowerCase().replace(/\.app$/, '');
  if (!q) return null;
  const names = (a) => [a.name, LABELS[a.bundle]].filter(Boolean).map((n) => n.toLowerCase()); // its own name and devmon's label
  return apps.find((a) => a.bundle.toLowerCase() === q || names(a).includes(q))
    ?? apps.find((a) => names(a).some((n) => n.startsWith(q)))
    ?? (q.length >= 3 ? apps.find((a) => names(a).some((n) => n.includes(q))) : null) ?? null;
}
