#!/usr/bin/env node
// Background agent. Installed as an always-on process (--daemon): every minute it logs a heartbeat, refreshes active
// minutes (eggs reaching 30 start hatching), starts creature designs and records running dev servers. It also hosts
// the folder watchers and, on macOS, the app sampler. Without --daemon it runs a single tick (older installs, tests).
import { statSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OS, P, SKILL_DIR } from './lib/paths.mjs';
import { logEvent, loadState, readJSON, writeJSON } from './lib/store.mjs';
import { update } from './lib/incubate.mjs';
import { startDueDesigns } from './lib/design.mjs';
import { refreshLevels } from './lib/level.mjs';
import { vaults } from './lib/obsidian.mjs';
import { processes, claudeRunning, devServers, folderWatcher, appSampler, secondsSinceKey, listen, LISTEN } from './lib/sensors.mjs';
import { bundleOfKey, installedApps } from './lib/apps.mjs';

const daemon = process.argv.includes('--daemon');
const live = (s) => s?.devmons.filter((d) => !d.retired && !d.stashed) ?? [];

function tick() {
  const procs = processes();
  logEvent({ src: 'agent', kind: 'tick', claude: claudeRunning(procs) });
  for (const { repo, server } of devServers(procs)) logEvent({ src: 'agent', kind: 'devserver', repo, server });
  try { // music and podcast apps count while they play
    const mine = live(loadState()).filter((d) => d.space.type === 'app' && LISTEN.has(d.space.bundle ?? bundleOfKey(d.space.key)));
    if (mine.length) { const apps = installedApps(); listen(Object.fromEntries(mine.map((d) => [d.space.key.replace(/^app:/, ''), apps.find((a) => a.bundle === (d.space.bundle ?? bundleOfKey(d.space.key)))?.path]).filter(([, p]) => p)), procs); }
  } catch {}
  try { update(); } catch {}
  try { refreshLevels(); } catch {}
  try { startDueDesigns(loadState()); } catch {}
}

if (!daemon) { tick(); process.exit(0); }

// one daemon at a time
const mine = readJSON(P.daemon, null);
if (mine?.pid && mine.pid !== process.pid) { try { process.kill(mine.pid, 0); process.exit(0); } catch {} }

const folders = folderWatcher();
const keysOk = OS === 'darwin' && secondsSinceKey() !== null; // keystroke detection works on this machine
// the apps that have a devmon (re-read every few seconds from state): bundle ID -> app id
let appMap = new Map(), appMapAt = 0;
const trackedApps = () => {
  if (Date.now() - appMapAt > 5000) { appMapAt = Date.now(); appMap = new Map(live(loadState()).filter((d) => d.space.type === 'app').map((d) => [d.space.bundle ?? bundleOfKey(d.space.key), d.space.key.replace(/^app:/, '')])); }
  return appMap;
};
const apps = keysOk ? appSampler(trackedApps) : null;
const status = () => writeJSON(P.daemon, { pid: process.pid, at: new Date().toISOString(), os: OS, keys: keysOk, folders: folders.roots(), folderProblems: folders.problems(), folderStats: folders.stats() });
// vaults are reported by devmon's plugin inside Obsidian, so the agent leaves them alone (no double counting)
const syncFolders = () => { const vaultRoots = new Set(vaults().map((v) => v.path)); // includes vault eggs made before devmon knew
  folders.sync(live(loadState()).filter((d) => d.space.type === 'folder' && !d.space.vault && !vaultRoots.has(d.space.root)).map((d) => d.space.root)); };

// When devmon's own code changes (an update), exit so the supervisor (launchd, systemd) starts the new code. Windows has
// no supervisor that restarts it, so there it keeps running until the next login or /devmon setup.
const codeStamp = () => {
  let newest = 0;
  for (const dir of ['scripts', 'scripts/lib', 'scripts/hooks']) {
    try { for (const f of readdirSync(join(SKILL_DIR, dir))) if (f.endsWith('.mjs')) newest = Math.max(newest, statSync(join(SKILL_DIR, dir, f)).mtimeMs); } catch {}
  }
  return newest;
};
const startedWith = codeStamp();

syncFolders(); status(); tick();
setInterval(() => {
  if (OS !== 'win32' && codeStamp() > startedWith) return stop(); // restarted with the new code within seconds
  tick(); syncFolders(); status();
}, 60000);
let lastState = 0; // pick up new folder devmons within seconds instead of a minute
setInterval(() => { try { const m = statSync(P.state).mtimeMs; if (m !== lastState) { lastState = m; syncFolders(); status(); } } catch {} }, 5000);
const stop = () => { folders.close(); apps?.close(); try { if (readJSON(P.daemon)?.pid === process.pid) rmSync(P.daemon, { force: true }); } catch {} process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
