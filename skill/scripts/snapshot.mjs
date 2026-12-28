#!/usr/bin/env node
// devmon snapshot: turn a GitHub username into a creature from public data. Reserved for battles (parked).
// Usage: node snapshot.mjs <username> [--svg out.svg] [--json out.json] [--data profile.json] [--no-fetch] [--git repo ...]
// Env: GITHUB_TOKEN (optional) unlocks the API, GraphQL stats and private contribution counts.
import { writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

// ---------- args ----------
const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const username = argv.find((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
if (!username) { console.error('usage: snapshot.mjs <github-username> [--svg f] [--json f] [--data f] [--no-fetch]'); process.exit(1); }

// ---------- deterministic randomness ----------
function fnv1a(s) { let h = 0x811c9dc5; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h; }
function rng(seed) { let a = seed; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- data collection ----------
const UA = { 'User-Agent': 'devmon', Accept: 'application/vnd.github+json' };
async function getText(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', ...headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${r.status} ${url}`); return r.text();
}
const getJSON = async (url, h) => JSON.parse(await getText(url, h));

// GITHUB_TOKEN from the environment, else ~/.devmon/.env (where setup moves it), else the skill folder's .env.
function githubToken() {
  let t = process.env.GITHUB_TOKEN;
  const dataEnv = join(process.env.DEVMON_HOME || join(homedir(), '.devmon'), '.env');
  for (const f of [dataEnv, new URL('../.env', import.meta.url)]) {
    if (t) break;
    try { t = readFileSync(f, 'utf8').match(/^\s*GITHUB_TOKEN\s*=\s*["']?([^"'\s#]+)/m)?.[1]; } catch {}
  }
  if (!t) return null;
  // Never send a non-GitHub credential (e.g. a Stripe or Trigger.dev key) to api.github.com.
  if (!/^(ghp|gho|ghu|ghs|github_pat)_/.test(t)) {
    console.error('devmon: GITHUB_TOKEN is not a GitHub token (expected ghp_ or github_pat_); ignoring it.');
    return null;
  }
  return t;
}

async function collect(user) {
  const p = { login: user, sources: [], repos: [], days: [], bio: null, id: null, createdAt: null,
              restricted: null, prs: null, reviews: null };
  const token = githubToken();
  const h = token ? { ...UA, Authorization: `Bearer ${token}` } : UA;
  try {
    const u = await getJSON(`https://api.github.com/users/${user}`, h);
    Object.assign(p, { id: u.id, bio: u.bio, createdAt: u.created_at });
    const repos = await getJSON(`https://api.github.com/users/${user}/repos?per_page=100&sort=pushed`, h);
    p.repos = repos.map((r) => ({ name: r.name, lang: r.language, stars: r.stargazers_count, fork: r.fork }));
    p.sources.push('rest-api');
  } catch (e) { p.sources.push(`rest-api unavailable (${e.message.split(' ')[0]})`); }

  if (token) { // GraphQL gives the calendar plus private-contribution counts
    try {
      const q = `query($l:String!){user(login:$l){createdAt contributionsCollection{restrictedContributionsCount totalPullRequestContributions totalPullRequestReviewContributions contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`;
      const r = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q, variables: { l: user } }) });
      const c = (await r.json()).data.user; const cc = c.contributionsCollection;
      p.createdAt = c.createdAt; p.restricted = cc.restrictedContributionsCount;
      p.prs = cc.totalPullRequestContributions; p.reviews = cc.totalPullRequestReviewContributions;
      p.days = cc.contributionCalendar.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, n: d.contributionCount })));
      p.sources.push('graphql');
    } catch (e) { p.sources.push('graphql failed'); }
  }

  if (!p.sources.includes('rest-api')) { // public HTML fallback
    try {
      const html = await getText(`https://github.com/${user}?tab=repositories`);
      for (const block of html.split('<li').slice(1)) {
        const name = block.match(/itemprop="name codeRepository"[^>]*>\s*([^<\s]+)/);
        if (!name) continue;
        const lang = block.match(/itemprop="programmingLanguage">([^<]+)</);
        const stars = block.match(/\/stargazers"[\s\S]*?<\/svg>\s*([\d,]+)/);
        p.repos.push({ name: name[1], lang: lang ? lang[1] : null, stars: stars ? +stars[1].replace(/,/g, '') : 0, fork: /Forked from/.test(block) });
      }
      const idm = html.match(/avatars\.githubusercontent\.com\/u\/(\d+)/); if (idm) p.id = +idm[1];
      const bio = html.match(/<meta name="description" content="([^"]*?)\.? GitHub is where/); if (bio) p.bio = bio[1];
      p.sources.push('profile-html');
    } catch (e) { p.sources.push('profile-html failed'); }
  }
  if (!p.days.length) {
    try {
      const html = await getText(`https://github.com/users/${user}/contributions`);
      const dates = Object.fromEntries([...html.matchAll(/data-date="([\d-]+)" id="([^"]+)"/g)].map((m) => [m[2], m[1]]));
      for (const m of html.matchAll(/<tool-tip[^>]*for="([^"]+)"[^>]*>(No|[\d,]+) contributions?/g))
        if (dates[m[1]]) p.days.push({ date: dates[m[1]], n: m[2] === 'No' ? 0 : +m[2].replace(/,/g, '') });
      p.days.sort((a, b) => a.date.localeCompare(b.date));
      p.sources.push('calendar-html');
    } catch (e) { p.sources.push('calendar-html failed'); }
  }
  return p;
}

// ---------- local git history (--git <repo>, repeatable) ----------
const EXT_LANG = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', ipynb: 'Jupyter Notebook', r: 'R', rs: 'Rust', c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', zig: 'Zig',
  go: 'Go', dart: 'Dart', kt: 'Kotlin', rb: 'Ruby', ex: 'Elixir', exs: 'Elixir', swift: 'Swift', erl: 'Erlang',
  hs: 'Haskell', ml: 'OCaml', elm: 'Elm', scala: 'Scala', clj: 'Clojure', fs: 'F#', java: 'Java', cs: 'C#', php: 'PHP',
  pl: 'Perl', sh: 'Shell', bash: 'Shell', zsh: 'Shell', lua: 'Lua', ps1: 'PowerShell', nix: 'Nix', html: 'HTML',
  css: 'CSS', scss: 'SCSS', vue: 'Vue', svelte: 'Svelte', astro: 'Astro', mdx: 'MDX' };
const GENERATED = /(^|\/)(node_modules|dist|build|out|\.next|vendor|coverage)\/|\.min\.\w+$|\.map$/;

// Reads your commits (by the repo's user.email) from local clones. Days merge by max, never sum,
// because GitHub's calendar may already count the same commits as private contributions.
function mergeGit(p, paths) {
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const byDay = Object.fromEntries(p.days.map((d) => [d.date, d.n]));
  const local = {}; let merges = 0;
  for (const dir of paths) {
    const name = dir.replace(/\/+$/, '').split('/').pop();
    try {
      const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
      const email = git('config', 'user.email').trim();
      const log = (...a) => git('log', '--all', `--author=${email}`, `--since=${since}`, ...a);
      const dates = log('--no-merges', '--format=%ad', '--date=short').split('\n').filter(Boolean);
      if (!dates.length) { p.sources.push(`git:${name} (no commits by you this year)`); continue; }
      for (const d of dates) local[d] = (local[d] || 0) + 1;
      merges += log('--merges', '--grep=^Merge pull request', '--format=%h').split('\n').filter(Boolean).length;
      const langs = {};
      for (const f of log('--no-merges', '--name-only', '--format=').split('\n')) {
        const lang = !GENERATED.test(f) && EXT_LANG[f.split('.').pop().toLowerCase()];
        if (lang) langs[lang] = (langs[lang] || 0) + 1;
      }
      const top = Object.entries(langs).sort((a, b) => b[1] - a[1])[0];
      p.repos.push({ name, lang: top ? top[0] : null, stars: 0, fork: false, local: true });
      p.sources.push(`git:${name}`);
    } catch { p.sources.push(`git:${name} failed`); }
  }
  let added = 0;
  for (const [d, n] of Object.entries(local)) { added += Math.max(0, n - (byDay[d] || 0)); byDay[d] = Math.max(byDay[d] || 0, n); }
  p.restricted = (p.restricted || 0) + added; // local-only commits are private work
  const first = [since, ...Object.keys(byDay)].sort()[0];
  p.days = []; // one entry per day through today: streak and last30 assume a gapless calendar
  for (let t = new Date(first + 'T12:00Z'); t <= new Date(); t = new Date(+t + 864e5)) {
    const date = t.toISOString().slice(0, 10); p.days.push({ date, n: byDay[date] || 0 });
  }
  if (merges) p.prs = Math.max(p.prs || 0, merges); // PRs you merged: a stand-in when GitHub can't see org PRs
  return p;
}

// Rough GitHub user-id -> signup date table, used only when createdAt is unknown.
const ID_DATES = [[1e6, 2011.9], [1e7, 2014.9], [2e7, 2016.5], [3e7, 2017.6], [4e7, 2018.4], [5e7, 2019.3], [6e7, 2020.1],
  [8e7, 2021.1], [1e8, 2022.2], [1.4e8, 2023.6], [1.8e8, 2024.7], [2.2e8, 2025.6], [2.6e8, 2026.5]];
function ageYears(p) {
  const now = new Date().getFullYear() + new Date().getMonth() / 12;
  if (p.createdAt) { const d = new Date(p.createdAt); return { years: now - (d.getFullYear() + d.getMonth() / 12), est: false }; }
  if (!p.id) return { years: 0, est: true };
  let prev = [0, 2008];
  for (const cur of ID_DATES) { if (p.id <= cur[0]) { const t = (p.id - prev[0]) / (cur[0] - prev[0]); return { years: Math.max(0, now - (prev[1] + t * (cur[1] - prev[1]))), est: true }; } prev = cur; }
  return { years: 0, est: true };
}

// ---------- types & palettes ----------
const TYPES = {
  Electric: { langs: ['TypeScript', 'JavaScript'], pal: ['#2a2410', '#f2c94c', '#fff3b0', '#3b82f6', '#1e1b4b'] },
  Grass:    { langs: ['Python', 'R', 'Jupyter Notebook'], pal: ['#13261a', '#4caf6e', '#a8e6b8', '#f4d35e', '#0b1f12'] },
  Steel:    { langs: ['Rust', 'C', 'C++', 'Zig'], pal: ['#1c1f24', '#9aa5b1', '#e1e7ed', '#e8743b', '#111418'] },
  Water:    { langs: ['Go', 'Dart', 'Kotlin'], pal: ['#0d2033', '#3fa7d6', '#b5e2fa', '#f7f7ff', '#071521'] },
  Fire:     { langs: ['Ruby', 'Elixir', 'Swift', 'Erlang'], pal: ['#2b0f0a', '#e4572e', '#ffb38a', '#ffd23f', '#1a0705'] },
  Psychic:  { langs: ['Haskell', 'OCaml', 'Elm', 'Scala', 'Clojure', 'F#', 'Lisp'], pal: ['#24102e', '#b565d8', '#ecc8ff', '#5ce1e6', '#14061c'] },
  Rock:     { langs: ['Java', 'C#', 'PHP', 'Perl'], pal: ['#2a2016', '#b08968', '#e6ccb2', '#7f5539', '#1a130c'] },
  Ghost:    { langs: ['Shell', 'Lua', 'Vim Script', 'Assembly', 'PowerShell', 'Nix'], pal: ['#15122b', '#6c63a8', '#c3bdf2', '#9be564', '#0b0918'] },
  Fairy:    { langs: ['HTML', 'CSS', 'SCSS', 'Vue', 'Svelte', 'Astro', 'MDX'], pal: ['#2e1426', '#f28dc1', '#ffd6ea', '#7dd3fc', '#1f0b19'] },
  Void:     { langs: [], pal: ['#0a0a12', '#3a3550', '#7b7396', '#c084fc', '#e9d5ff'] }, // no public code at all
  Normal:   { langs: [], pal: ['#222222', '#c8b8a2', '#f1e9dd', '#8d99ae', '#111111'] },
};
const typeForLang = (l) => (l ? Object.keys(TYPES).find((t) => TYPES[t].langs.includes(l)) || 'Normal' : 'Void');

// ---------- body plans (left half; col 7 is the centre line, mirrored) ----------
// . empty  b body  o optional body  E eye  a accent  h horn (stage>=2)  s spike (stage>=2)  w wing/fin (stage 3)
const PLANS = {
  blob:      ['........','........','...h....','...h....','....oobb','...obbbb','..obbbbb','..bbEbbb','.wbbbbbb','.wobbbaa','.w.bbbaa','..obbbbb','...bbbbb','...bb.ob','........','........'],
  quadruped: ['........','..h.....','..hh....','...bbbbb','..bbbbbb','..bEbbbb','..bbbbbb','...obbaa','..obbbbb','.wbbbbbb','.wbbbbbb','..bbbbbb','..bb.bb.','..bb.bb.','..oo.oo.','........'],
  bird:      ['........','....hh..','....h...','....bbbb','...bbbbb','...bEbbb','...bbbaa','....bbaa','.w.bbbbb','ww.bbbbb','wwwbbbbb','.wwobbbb','...obbbb','....bb..','........','........'],
  serpent:   ['........','...h....','....h...','....bbbb','...bbbbb','...bEbbb','....bbbb','.....bbb','..s..bbb','...obbbb','..bbbbbb','.obbaabb','.bbbbbbb','..bbbbbb','........','........'],
  golem:     ['........','...hh...','....bbbb','....bEbb','....bbbb','.ss.bbbb','.bbbbbbb','.bbbaabb','.bb.bbbb','.bb.bbbb','.oo.bbbb','....bbbb','....bb..','...bbb..','........','........'],
  wisp:      ['........','....h...','...hh...','.....obb','....bbbb','...bbbbb','..bbEbbb','..bbbbbb','.w.bbbbb','ww.obbbb','.w..bbbb','....obbb','.....obb','......ob','........','........'],
};

// ---------- derive creature ----------
function derive(p) {
  const seed = fnv1a(p.login.toLowerCase());
  const r = rng(seed);
  const own = p.repos.filter((x) => !x.fork);
  const weight = {};
  for (const x of own) if (x.lang) weight[x.lang] = (weight[x.lang] || 0) + 1 + Math.log2(1 + x.stars);
  const langs = Object.entries(weight).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  const type = typeForLang(langs[0]);
  const stars = own.reduce((s, x) => s + x.stars, 0);
  // The calendar already includes restricted (private) contributions, so subtract rather than add.
  const total = p.days.reduce((s, d) => s + d.n, 0);
  const pub = Math.max(0, total - (p.restricted || 0));
  const active = p.days.filter((d) => d.n > 0);
  const last30 = p.days.slice(-30).filter((d) => d.n > 0).length;
  let streak = 0, run = 0; for (const d of p.days) { run = d.n > 0 ? run + 1 : 0; streak = Math.max(streak, run); }
  const weekend = active.length ? active.filter((d) => [0, 6].includes(new Date(d.date + 'T12:00Z').getUTCDay())).length / active.length : 0;
  const maxDay = Math.max(0, ...p.days.map((d) => d.n));
  const age = ageYears(p);
  const L = Math.log2;

  const level = Math.max(1, Math.min(100, Math.round(4 * L(1 + total) + 3 * age.years + 2 * L(1 + stars) + 0.3 * own.length)));
  const stage = level < 15 ? 1 : level < 35 ? 2 : 3;
  const clamp = (v) => Math.max(1, Math.min(150, Math.round(v)));
  const stats = {
    HP:  clamp(40 + 8 * age.years + 4 * L(1 + total)),
    ATK: clamp(30 + 8 * L(1 + (p.prs ?? own.length)) + 4 * L(1 + stars)),
    DEF: clamp(30 + 10 * L(1 + (p.reviews ?? 0)) + 3 * age.years),
    SPD: clamp(30 + 2.5 * last30 + 2 * L(1 + maxDay)),
  };

  const traits = [];
  if (!total && !own.length) traits.push(['Cloaked', 'No public activity: all work happens behind private walls']);
  if (p.restricted && p.restricted > pub) traits.push(['Shadow Worker', 'Most contributions are in private repos']);
  if (streak >= 14) traits.push(['Relentless', `${streak}-day contribution streak`]);
  if (active.length >= 10 && weekend > 0.35) traits.push(['Weekend Warrior', `${Math.round(weekend * 100)}% of active days fall on weekends`]);
  if (active.length >= 5 && maxDay >= 8 * (total / active.length)) traits.push(['Burst Coder', 'Ships in big bursts']);
  if (p.reviews && p.reviews > (p.prs || 0)) traits.push(['Guardian', 'Reviews more than it opens']);
  if (own.length >= 20 && stars < own.length) traits.push(['Tinkerer', `${own.length} repos, few stars`]);
  if (stars >= 100) traits.push(['Star-Touched', `${stars} stars earned`]);
  if (langs.length >= 5) traits.push(['Polyglot', `${langs.length} languages`]);

  const planName = Object.keys(PLANS)[seed % Object.keys(PLANS).length];
  return { login: p.login, seed, type, secondaryLang: langs[1] || null, topLang: langs[0] || null, plan: planName,
           level, stage, stats, traits, age, data: { publicContributions: pub, privateContributions: p.restricted,
           repos: own.length, stars, activeDays: active.length, last30, streak, sources: p.sources, bio: p.bio },
           grid: sprite(planName, type, stage, r, traits) };
}

// ---------- sprite ----------
function shade(hex, f) { const n = parseInt(hex.slice(1), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v * f)))); return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''); }
function sprite(planName, type, stage, r, traits) {
  const [outline, base, light, accent, eye] = TYPES[type].pal;
  const glow = traits.some((t) => ['Cloaked', 'Shadow Worker'].includes(t[0]));
  const half = PLANS[planName].map((row) => [...row].map((ch) => {
    if (ch === 'o') return r() < 0.5 ? 'b' : '.';
    if (ch === 'h' || ch === 's') return stage >= 2 ? (ch === 'h' ? 'a' : 'b') : '.';
    if (ch === 'w') return stage >= 3 ? 'a' : '.';
    return ch;
  }));
  const kind = half.map((row) => [...row, ...[...row].reverse()]); // 16x16
  const H = kind.length, W = kind[0].length;
  const filled = (x, y) => y >= 0 && y < H && x >= 0 && x < W && kind[y][x] !== '.';
  const grid = kind.map((row, y) => row.map((k, x) => {
    if (k === '.') return [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dx, dy]) => filled(x + dx, y + dy)) ? outline : null;
    if (k === 'E') return glow ? accent : eye;
    if (k === 'a') return accent;
    if (!filled(x, y - 1)) return light;            // top highlight
    if (!filled(x, y + 1)) return shade(base, 0.7); // bottom shadow
    return base;
  }));
  return grid;
}

// ---------- renderers ----------
const ansiFg = (h) => `\x1b[38;2;${parseInt(h.slice(1, 3), 16)};${parseInt(h.slice(3, 5), 16)};${parseInt(h.slice(5, 7), 16)}m`;
const ansiBg = (h) => ansiFg(h).replace('[38', '[48');
function ansiSprite(grid) {
  const lines = [];
  for (let y = 0; y < grid.length; y += 2) {
    let s = '';
    for (let x = 0; x < grid[0].length; x++) {
      const t = grid[y][x], b = grid[y + 1]?.[x] ?? null;
      s += !t && !b ? ' ' : t && !b ? `${ansiFg(t)}▀\x1b[0m` : !t && b ? `${ansiFg(b)}▄\x1b[0m` : `${ansiFg(t)}${ansiBg(b)}▀\x1b[0m`;
    }
    lines.push(s);
  }
  return lines;
}
const bar = (v) => '█'.repeat(Math.round(v / 10)).padEnd(15, '░');
function card(c) {
  const sp = ansiSprite(c.grid);
  const info = [
    `\x1b[1m@${c.login}\x1b[0m  Lv.${c.level} ${c.type}${c.secondaryLang && typeForLang(c.secondaryLang) !== c.type ? '/' + typeForLang(c.secondaryLang) : ''}`,
    `\x1b[2m${c.plan} · stage ${c.stage} · ${c.age.years.toFixed(1)}y${c.age.est ? '~' : ''}${c.data.sources.some((s) => /^git:[^ ]+$/.test(s)) ? ' · +git' : ''}\x1b[0m`,
    ...Object.entries(c.stats).map(([k, v]) => `${k.padEnd(3)} ${bar(v)} ${v}`),
    c.traits.length ? `\x1b[2m${c.traits.map((t) => t[0]).join(' · ')}\x1b[0m` : '',
  ];
  return sp.map((l, i) => `  ${l}   ${info[i] || ''}`).join('\n');
}
function svg(c, px = 12) {
  const W = c.grid[0].length * px, H = c.grid.length * px;
  const rects = c.grid.flatMap((row, y) => row.map((col, x) => col ? `<rect x="${x * px}" y="${y * px}" width="${px}" height="${px}" fill="${col}"/>` : '')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="crispEdges">${rects}</svg>`;
}

// ---------- main ----------
const profile = opt('--data') ? JSON.parse(readFileSync(opt('--data'), 'utf8'))
  : argv.includes('--no-fetch') ? { login: username, sources: ['none'], repos: [], days: [] } : await collect(username);
profile.login = profile.login || username;
const gitPaths = argv.flatMap((a, i) => (a === '--git' && argv[i + 1] ? [argv[i + 1]] : []));
if (gitPaths.length) mergeGit(profile, gitPaths);
const creature = derive(profile);
console.log('\n' + card(creature) + '\n');
if (opt('--svg')) writeFileSync(opt('--svg'), svg(creature));
if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify({ ...creature, grid: undefined, pixels: creature.grid }, null, 2));
