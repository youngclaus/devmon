// Spaces: what a devmon can be bound to, where they come from, and whether devmon can reach them right now.
// Repos come from the session's current directory ("here"); Obsidian vaults are found automatically; any other folder
// is "here" or a path the user gives ("folder <path>"); tools and apps by name.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { basename, resolve, join } from 'node:path';
import { OS, HOME, P } from './paths.mjs';
import { lastEvents, readJSON } from './store.mjs';
import { vaults, isVault, vaultSpace, pluginStatus } from './obsidian.mjs';
import { installedApps, findApp, appSpace, bundleOfKey, FEATURED } from './apps.mjs';
import * as inst from './install.mjs';

const git = (cwd, ...a) => { try { return execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }).trim(); } catch { return null; } };

// git@github.com:Org/Repo.git and https://github.com/Org/Repo -> github.com/org/repo, so moves and re-clones keep one identity.
export function normalizeRemote(url) {
  if (!url) return null;
  const m = url.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

const EXT_TYPE = {};
for (const [type, exts] of Object.entries({
  Electric: 'ts tsx js jsx mjs cjs', Grass: 'py ipynb r', Steel: 'rs c h cpp cc hpp zig', Water: 'go dart kt',
  Fire: 'rb ex exs swift erl', Psychic: 'hs ml elm scala clj fs', Rock: 'java cs php pl',
  Ghost: 'sh bash zsh lua ps1 nix', Fairy: 'html css scss vue svelte astro mdx',
})) for (const e of exts.split(' ')) EXT_TYPE[e] = type;
const SKIP = /(^|\/)(node_modules|dist|build|out|\.next|vendor|coverage)\/|\.min\.\w+$|\.map$/;

function repoType(root) { // most common language among tracked source files
  const counts = {};
  for (const f of (git(root, 'ls-files') || '').split('\n')) {
    const t = !SKIP.test(f) && EXT_TYPE[f.split('.').pop().toLowerCase()];
    if (t) counts[t] = (counts[t] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Normal';
}

export function here(cwd = process.cwd()) {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  if (root) {
    const remote = normalizeRemote(git(root, 'remote', 'get-url', 'origin'));
    return { type: 'repo', key: remote ? `repo:${remote}` : `repo:path:${root}`, label: basename(root), root, remote, element: repoType(root) };
  }
  const dir = resolve(cwd);
  if (isVault(dir)) return vaultSpace(dir);
  return { type: 'folder', key: `folder:${dir}`, label: basename(dir) || dir, root: dir, element: 'Psychic' };
}

export const NAMED = [{ type: 'tool', key: 'tool:claude-code', label: 'Claude Code', element: 'Steel' }];
// Apps: any installed app can get a devmon (/devmon apps lists them); a few are featured in /devmon spaces.
const featuredApps = () => (OS === 'darwin' ? installedApps().filter((a) => FEATURED.includes(a.bundle)).map(appSpace) : []);

// null when devmon can track the space now; otherwise the reason it can't.
export function unreachable(space) {
  const tick = lastEvents().agent;
  const tickAge = tick ? (Date.now() - Date.parse(tick.t)) / 60000 : Infinity;
  if (!inst.agent?.installed?.() || tickAge > 3) return "the background agent isn't running. Run /devmon doctor.";
  if (space.type === 'tool') return inst.claudeHooksInstalled() === inst.CLAUDE_EVENT_COUNT ? null : 'Claude Code hooks are missing. Run /devmon setup.';
  if (space.type === 'repo') {
    if (space.root && !existsSync(space.root)) return `the repo isn't at ${space.root} anymore.`;
    if (inst.globalHooksPath() !== P.gitHooks || !inst.gitWrappersOk()) return "devmon's git hooks aren't active. Run /devmon setup.";
    const local = space.root && inst.localHooksPath(space.root);
    if (local) return `this repo uses its own hooks path (${local}), so devmon can't see its commits.`;
    return null;
  }
  // folders and apps are watched by the always-on agent, which reports what it's running in daemon.json
  const d = readJSON(P.daemon, null), daemonLive = d && Date.now() - Date.parse(d.at) < 3 * 60000;
  if (space.type === 'folder' && (space.vault || isVault(space.root))) { // tracked by devmon's plugin inside Obsidian
    if (!existsSync(space.root)) return `the vault isn't at ${space.root} anymore.`;
    const p = pluginStatus(space.root);
    return p.version && p.enabled ? null : "it needs devmon's Obsidian plugin. Run /devmon obsidian install.";
  }
  if (space.type === 'folder') {
    if (!daemonLive) return 'folder tracking needs the always-on background agent. Run /devmon setup to update it.';
    return space.root && !existsSync(space.root) ? `the folder isn't at ${space.root} anymore.` : null;
  }
  if (space.type === 'app') {
    if (OS !== 'darwin') return 'app tracking is only available on macOS.';
    const bundle = space.bundle ?? bundleOfKey(space.key);
    if (!installedApps().some((a) => a.bundle === bundle)) return `${space.label} isn't installed in Applications.`;
    if (!daemonLive) return 'app tracking needs the always-on background agent. Run /devmon setup to update it.';
    if (!d.keys) return "keystroke detection isn't available on this Mac, so app tracking can't work without a permission.";
    return null;
  }
  if (space.type === 'broad') return null;
  return 'unknown space type.';
}

// Resolve what the user typed after "new". Other repos by name are refused: only "here" counts.
export function resolveSpace(query, cwd = process.cwd()) {
  const q = (query || '').trim().toLowerCase();
  const h = here(cwd);
  if (['here', '.', h.key.toLowerCase(), h.label.toLowerCase()].includes(q)) return { space: h };
  const named = NAMED.find((s) => s.label.toLowerCase() === q || s.key === q || s.key.split(':')[1] === q);
  if (named) return { space: named };
  const app = OS === 'darwin' && findApp(q); // any installed app, by name or bundle ID
  if (app && !vaults().some((v) => v.name.toLowerCase() === q)) return { space: appSpace(app) };
  const vault = vaults().find((v) => v.name.toLowerCase() === q || v.path.toLowerCase() === q);
  if (vault) return { space: vaultSpace(vault.path) };
  const m = /^folder\s+(.+)$/i.exec((query || '').trim()); // a folder the user points at directly
  if (m) {
    const dir = resolve(m[1].replace(/^~(?=$|[\/])/, HOME).replace(/^["']|["']$/g, ''));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return { error: `There's no folder at ${dir}.` };
    return { space: isVault(dir) ? vaultSpace(dir) : { type: 'folder', key: `folder:${dir}`, label: basename(dir) || dir, root: dir, element: 'Psychic' } };
  }
  return { error: `"${query}" isn't a space you can create from here. Use "here" for ${h.type === 'repo' ? 'this repo' : 'this folder'} (${h.label}), a vault name, \"folder <path>\" for any other folder, an installed app (see /devmon apps), or ${NAMED.map((s) => s.label).join(', ')}. For another repo, open a session there and run /devmon new here.` };
}

// Everything an egg can be made for from here, apps included, for the editor's menu: `arg` is what "devmon new" takes.
export function options(state, cwd = process.cwd()) {
  const taken = new Set((state?.devmons ?? []).filter((d) => !d.stashed).map((d) => d.space.key)), h = here(cwd);
  const list = [{ ...h, group: 'Open here', arg: 'here' }, ...NAMED.map((s) => ({ ...s, group: 'Claude', arg: s.key })),
    ...vaults().map((v) => ({ ...vaultSpace(v.path), group: 'Obsidian vaults', arg: v.path })).filter((v) => v.key !== h.key),
    ...(OS === 'darwin' ? installedApps() : []).map((a) => ({ ...appSpace(a), group: 'Apps', arg: a.bundle }))];
  let apps; // the check is the same for every installed app, so it's made once
  return list.map((s) => { const has = taken.has(s.key); return { key: s.key, label: s.label, group: s.group, arg: s.arg, type: s.type, has, why: has ? null : s.type === 'app' ? (apps ??= { why: unreachable(s) }).why : unreachable(s) }; });
}

export const listFromHere = (cwd = process.cwd()) => {
  const h = here(cwd);
  return [h, ...vaults().map((v) => vaultSpace(v.path)).filter((v) => v.key !== h.key), ...NAMED, ...featuredApps()];
};
