// Cross-platform locations. Data lives in ~/.devmon (override with DEVMON_HOME); code lives in the skill folder.
import { homedir, platform } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const OS = platform(); // 'darwin' | 'linux' | 'win32'
export const HOME = homedir();
export const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR = process.env.DEVMON_HOME ? resolve(process.env.DEVMON_HOME) : join(HOME, '.devmon');

export const P = {
  state: join(DATA_DIR, 'state.json'),
  install: join(DATA_DIR, 'install.json'),
  incubator: join(DATA_DIR, 'incubator.json'),
  lock: join(DATA_DIR, 'state.lock'),
  surfaces: join(DATA_DIR, 'surfaces.json'),
  daemon: join(DATA_DIR, 'daemon.json'),
  folderCounts: join(DATA_DIR, 'folder-counts.json'),
  transcripts: join(DATA_DIR, 'transcripts.json'),
  paused: join(DATA_DIR, 'paused'),
  ide: join(DATA_DIR, 'ide'),
  notified: join(DATA_DIR, 'notified'),
  events: join(DATA_DIR, 'events'),
  logs: join(DATA_DIR, 'logs'),
  backups: join(DATA_DIR, 'backups'),
  gitHooks: join(DATA_DIR, 'git-hooks'),
  env: join(DATA_DIR, '.env'),
  skillEnv: join(SKILL_DIR, '.env'),
  claudeSettings: join(HOME, '.claude', 'settings.json'),
  macPlist: join(HOME, 'Library', 'LaunchAgents', 'dev.devmon.agent.plist'),
  linuxUnitDir: join(HOME, '.config', 'systemd', 'user'),
  winLauncher: join(DATA_DIR, 'agent-launcher.vbs'),
  binDir: join(HOME, '.local', 'bin'),
  shim: join(HOME, '.local', 'bin', OS === 'win32' ? 'devmon.cmd' : 'devmon'),
  script: (...p) => join(SKILL_DIR, 'scripts', ...p),
};

// Paths written into shell scripts and hook commands: forward slashes work in Git Bash on Windows too.
export const shPath = (p) => (OS === 'win32' ? p.replace(/\\/g, '/') : p);
export const NODE = process.execPath;
