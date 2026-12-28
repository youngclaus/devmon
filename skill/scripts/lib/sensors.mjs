// Sensors run by the always-on background agent. Only actions count, never viewing (see references/design.md).
//   dev servers: running dev-server processes, matched to a repo by working folder (uptime; never a signal)
//   folders:     creates, edits and deletes reported by the OS (words and links counted locally; numbers only)
//   apps:        keystrokes while a tracked app is in front (macOS; no permission needed); nothing else is recorded
//   listening:   for music and podcast apps, minutes they're playing sound, in front or not (macOS; no permission needed)
import { execFileSync } from 'node:child_process';
import { existsSync, readlinkSync, readFileSync, statSync, readdirSync, watch } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { OS, P } from './paths.mjs';
import { logEvent, readJSON, writeJSON } from './store.mjs';

const sh = (cmd, args, timeout = 4000) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, maxBuffer: 32 << 20 }); } catch { return ''; } };

// ---------- processes ----------
export function processes() { // [{ pid, args }]
  if (OS === 'win32') return sh('tasklist', ['/FO', 'CSV', '/NH']).split('\n').map((l) => ({ pid: +l.split('","')[1]?.replace(/"/g, ''), args: l.split('","')[0].replace(/"/g, '') })).filter((p) => p.pid);
  return sh('ps', ['-A', '-ww', '-o', 'pid=,args=']).split('\n').map((l) => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m ? { pid: +m[1], args: m[2] } : null; }).filter(Boolean);
}
// The native install runs as `claude`; an npm install runs as `node …/claude-code/cli.js`.
export const claudeRunning = (procs) => procs.some((p) => p.args.split(/\s+/).slice(0, 2).some((t) => /(^|[\/\\])claude(\.exe)?$/i.test(t) || /claude-code[\/\\]cli\.m?js$/i.test(t)));

const DEV = [
  [/\bnext(\.js)?\s+dev\b/, 'next dev'], [/(^|[\s\/])vite(\.m?js)?(?!\s+(build|preview))(\s|$)/, 'vite'], [/\bnuxt\s+dev\b/, 'nuxt dev'], [/\bastro\s+dev\b/, 'astro dev'],
  [/\bremix\s+dev\b/, 'remix dev'], [/webpack(-dev-server|\s+serve)\b/, 'webpack serve'], [/react-scripts\s+start\b/, 'react-scripts start'],
  [/\bng\s+serve\b/, 'ng serve'], [/\bgatsby\s+develop\b/, 'gatsby develop'], [/\brails\s+(s|server)\b/, 'rails server'],
  [/manage\.py\s+runserver\b/, 'django runserver'], [/\bflask\s+run\b/, 'flask run'], [/\buvicorn\b.*--reload/, 'uvicorn --reload'],
  [/\bnodemon\b/, 'nodemon'], [/artisan\s+serve\b/, 'artisan serve'], [/\bhugo\s+server\b/, 'hugo server'], [/\bjekyll\s+serve\b/, 'jekyll serve'],
  [/\bphx\.server\b/, 'phoenix server'], [/\b(npm|pnpm|yarn|bun)\s+(run\s+)?dev\b/, 'npm run dev'], [/\bwrangler\s+dev\b/, 'wrangler dev'],
];
export const devServerName = (args) => DEV.find(([re]) => re.test(args))?.[1] ?? null;

// macOS `lsof -a -d cwd -p 1,2 -Fpn` output: p<pid> then n<path>, repeated.
export function parseLsofCwd(text) {
  const out = {}; let pid = null;
  for (const line of String(text).split('\n')) { if (line[0] === 'p') pid = +line.slice(1); else if (line[0] === 'n' && pid) out[pid] = line.slice(1); }
  return out;
}
function cwds(pids) {
  if (!pids.length) return {};
  if (OS === 'darwin') return parseLsofCwd(sh('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn']));
  if (OS === 'linux') return Object.fromEntries(pids.map((p) => { try { return [p, readlinkSync(`/proc/${p}/cwd`)]; } catch { return [p, null]; } }));
  return {}; // Windows: no cheap way to read another process's folder; dev servers aren't tracked there
}
export function repoRoot(dir) { for (let d = dir; d && d !== dirname(d); d = dirname(d)) if (existsSync(join(d, '.git'))) return d; return null; }
export function devServers(procs) { // one entry per repo with a dev server running
  const hits = procs.map((p) => ({ ...p, server: devServerName(p.args) })).filter((p) => p.server);
  const dirs = cwds(hits.map((p) => p.pid)), byRepo = {};
  for (const h of hits) { const repo = dirs[h.pid] && repoRoot(dirs[h.pid]); if (repo && !byRepo[repo]) byRepo[repo] = h.server; }
  return Object.entries(byRepo).map(([repo, server]) => ({ repo, server }));
}

// ---------- folders ----------
const IGNORE = /(^|[\/\\])(\.obsidian|\.git|node_modules|\.trash|\.DS_Store)([\/\\]|$)/;
const TEXT = new Set(['.md', '.markdown', '.txt', '.org']);
const wordsIn = (s) => (s.match(/[\p{L}\p{N}'’-]+/gu) || []).length;
const linksIn = (s) => (s.match(/\[\[[^\]\n]+\]\]|\]\([^)\n]+\)/g) || []).length;
export function folderWatcher() {
  const watchers = new Map(), timers = new Map(), problems = {}; // problems: root -> why it can't be watched
  const stats = {}; // root -> { reported, recorded, dropped: { reason: count }, last }
  const stat = (r) => (stats[r] ??= { reported: 0, recorded: 0, dropped: {}, last: null });
  const drop = (r, why) => { const s = stat(r); s.dropped[why] = (s.dropped[why] || 0) + 1; };
  const blocked = (root, e) => { problems[root] = e?.code === 'EPERM' || e?.code === 'EACCES' ? 'blocked' : String(e?.code || e?.message || e); };
  const counts = readJSON(P.folderCounts, {}); let dirty = false; // per file: { w: words, l: links }, persisted
  const persist = () => { if (dirty) { try { writeJSON(P.folderCounts, counts); } catch {} dirty = false; } };
  setInterval(persist, 30000).unref();
  function handle(root, file) {
    let kind, wordsAdded = 0, linksAdded = 0;
    if (!existsSync(file)) { if (!(file in counts)) return drop(root, 'gone before it was read'); delete counts[file]; dirty = true; kind = 'delete'; }
    else {
      let st; try { st = statSync(file); } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') blocked(root, e); return drop(root, `can't read (${e.code})`); }
      if (!st.isFile()) return drop(root, 'a folder, not a file');
      const known = file in counts;
      kind = known ? 'edit' : Date.now() - (st.birthtimeMs || st.ctimeMs) < 15000 ? 'create' : 'edit';
      if (TEXT.has(extname(file).toLowerCase()) && st.size < 4 << 20) {
        let text = ''; try { text = readFileSync(file, 'utf8'); } catch {}
        const now = { w: wordsIn(text), l: linksIn(text) }, before = counts[file];
        if (before) { wordsAdded = Math.max(0, now.w - before.w); linksAdded = Math.max(0, now.l - before.l); }
        else if (kind === 'create') { wordsAdded = now.w; linksAdded = now.l; } // an existing note seen for the first time is only a baseline
        counts[file] = now;
      } else counts[file] = counts[file] || { w: 0, l: 0 };
      dirty = true;
    }
    logEvent({ src: 'folder', kind, root, file, wordsAdded, linksAdded });
    stat(root).recorded++;
  }
  return {
    sync(roots) {
      for (const [r, w] of watchers) if (!roots.includes(r)) { w.close(); watchers.delete(r); }
      for (const r of roots) {
        try { readdirSync(r); delete problems[r]; } // re-checked every minute: can the agent still read it?
        catch (e) { blocked(r, e); watchers.get(r)?.close(); watchers.delete(r); continue; }
        if (watchers.has(r)) continue;
        try {
          watchers.set(r, watch(r, { recursive: true }, (_type, name) => {
            const s = stat(r); s.reported++; s.last = new Date().toISOString();
            if (!name || IGNORE.test(String(name))) return drop(r, 'ignored (.obsidian, .git, …)');
            const file = join(r, String(name));
            clearTimeout(timers.get(file));
            timers.set(file, setTimeout(() => { timers.delete(file); handle(r, file); }, 1500)); // one event per burst of saves
          }));
        } catch (e) { blocked(r, e); }
      }
    },
    roots: () => [...watchers.keys()].filter((r) => !problems[r]),
    problems: () => ({ ...problems }),
    stats: () => JSON.parse(JSON.stringify(stats)),
    close() { for (const w of watchers.values()) w.close(); watchers.clear(); persist(); },
  };
}

// ---------- apps (macOS) ----------
export function parseFrontBundle(text) { return /"?CFBundleIdentifier"?\s*=\s*"([^"]+)"/.exec(String(text))?.[1] ?? null; }
// The bundle ID of the app in front (macOS), or null.
export function frontBundle() {
  if (OS !== 'darwin') return null;
  const asn = sh('lsappinfo', ['front']).trim();
  return asn ? parseFrontBundle(sh('lsappinfo', ['info', '-only', 'bundleID', asn])) : null;
}
// Seconds since the last key press (keyboard only; mouse and scrolling don't count). null if unavailable.
export function secondsSinceKey() {
  if (OS !== 'darwin') return null;
  const v = parseFloat(sh('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("CoreGraphics"); $.CGEventSourceSecondsSinceLastEventType(0, 10)']));
  return Number.isFinite(v) ? v : null;
}
// Apps you use by listening. For these a minute counts while they play, even in the background; what's playing is never read.
export const LISTEN = new Set(['com.spotify.client', 'com.apple.Music', 'com.apple.podcasts', 'com.tidal.desktop', 'com.deezer.deezer-desktop', 'com.amazon.music', 'fm.overcast.overcast', 'au.com.shiftyjelly.podcasts', 'com.roon.Roon', 'com.audible.iphone']);
// macOS keeps the computer awake while sound plays, and says for which process: "pid 170(coreaudiod): … preventuseridlesleep" then "Created for PID: 999."
export function parsePlaying(text) {
  const pids = new Set(); let audio = false;
  for (const l of String(text).split('\n')) {
    if (/^\s*pid \d+/.test(l)) audio = /\(coreaudiod\).*com\.apple\.audio\./i.test(l);
    const m = audio && /Created for PID:\s*(\d+)/i.exec(l); if (m) pids.add(+m[1]);
  }
  return pids;
}
export const playingApps = (paths, procs, pids) => Object.keys(paths).filter((id) => procs.some((p) => pids.has(p.pid) && p.args.startsWith(`${paths[id]}/`)));
// paths: app id -> its .app folder, for the listening apps that have a devmon. Logs one event a minute for each that's playing.
export function listen(paths, procs, read = () => (OS === 'darwin' ? sh('pmset', ['-g', 'assertions']) : '')) {
  if (!Object.keys(paths).length) return [];
  const on = playingApps(paths, procs, parsePlaying(read())); for (const app of on) logEvent({ src: 'app', kind: 'playing', app }); return on;
}
// tracked(): bundle ID -> app id (as in the space key "app:<id>"), for apps that have a devmon. Nothing about other
// apps is ever recorded.
export function appSampler(tracked, intervalMs = 10000, front = frontBundle, keys = secondsSinceKey) {
  const lastLogged = {};
  const timer = setInterval(() => {
    const app = tracked().get(front());
    if (!app) return; // only ask about keys while a tracked app is in front
    const s = keys();
    if (s !== null && s * 1000 < intervalMs && Date.now() - (lastLogged[app] || 0) > 55000) { // at most one event a minute
      lastLogged[app] = Date.now();
      logEvent({ src: 'app', kind: 'keys', app });
    }
  }, intervalMs);
  timer.unref?.();
  return { close: () => clearInterval(timer) };
}
