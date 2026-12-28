// Obsidian vaults: found automatically from Obsidian's own list of vaults, and tracked by devmon's plugin running
// inside Obsidian (Obsidian already has access to the vault, so it works wherever the vault lives, ~/Documents included).
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { OS, HOME, P, DATA_DIR, SKILL_DIR } from './paths.mjs';
import { readJSON } from './store.mjs';

const REGISTRY = {
  darwin: join(HOME, 'Library', 'Application Support', 'obsidian', 'obsidian.json'),
  win32: join(process.env.APPDATA || join(HOME, 'AppData', 'Roaming'), 'obsidian', 'obsidian.json'),
  linux: join(process.env.XDG_CONFIG_HOME || join(HOME, '.config'), 'obsidian', 'obsidian.json'),
}[OS];
const PLUGIN_SRC = join(SKILL_DIR, 'obsidian');
const pluginDir = (vault) => join(vault, '.obsidian', 'plugins', 'devmon');
const enabledFile = (vault) => join(vault, '.obsidian', 'community-plugins.json');
const checkinFile = (vault) => join(DATA_DIR, 'obsidian', `${createHash('sha1').update(vault).digest('hex').slice(0, 12)}.json`);

// Every vault Obsidian knows about (newest first).
export function vaults() {
  const reg = readJSON(REGISTRY, null);
  return Object.values(reg?.vaults ?? {}).filter((v) => v?.path).sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .map((v) => ({ path: resolve(v.path), name: basename(v.path), open: !!v.open }));
}
export const isVault = (dir) => existsSync(join(dir, '.obsidian')) || vaults().some((v) => v.path === resolve(dir));
export const vaultSpace = (dir) => ({ type: 'folder', key: `folder:${resolve(dir)}`, label: basename(dir), root: resolve(dir), element: 'Psychic', vault: true });

export function pluginStatus(vault) {
  const version = readJSON(join(pluginDir(vault), 'manifest.json'), null)?.version ?? null;
  const enabled = (readJSON(enabledFile(vault), []) || []).includes('devmon');
  const checkin = readJSON(checkinFile(vault), null);
  const reporting = !!checkin && Date.now() - Date.parse(checkin.at) < 15 * 60000;
  return { vault, version, enabled, checkin, reporting, latest: readJSON(join(PLUGIN_SRC, 'manifest.json'), {}).version };
}

// Copy the plugin into the vault and switch it on. Obsidian picks it up on its next start (or "Reload app").
export function installPlugin(vault) {
  const dir = pluginDir(vault);
  mkdirSync(dir, { recursive: true });
  for (const f of ['manifest.json', 'main.js']) copyFileSync(join(PLUGIN_SRC, f), join(dir, f));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ dataDir: DATA_DIR }, null, 2) + '\n');
  const list = readJSON(enabledFile(vault), []) || [];
  if (!list.includes('devmon')) writeFileSync(enabledFile(vault), JSON.stringify([...list, 'devmon'], null, 2) + '\n');
}
export function uninstallPlugin(vault) {
  rmSync(pluginDir(vault), { recursive: true, force: true });
  const list = readJSON(enabledFile(vault), null);
  if (Array.isArray(list) && list.includes('devmon')) writeFileSync(enabledFile(vault), JSON.stringify(list.filter((x) => x !== 'devmon'), null, 2) + '\n');
  rmSync(checkinFile(vault), { force: true });
}
