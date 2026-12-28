// Designs a devmon's creature with a background `claude -p` call: at hatch (16x16, plus its essence: an abstract theme
// distilled from how its space is worked) and at each evolution (20, 24, 32), growing along that essence.
// Looks are decided only at stage changes; nothing here changes a devmon between them.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OS, HOME, P, NODE } from './paths.mjs';
import { readJSON } from './store.mjs';
import { matches } from './incubate.mjs';
import { claudeTheme, editorThemes } from './surface.mjs';
import { ROLES, rng, hexToHsl } from './art.mjs';
import { validateMove, cleanMove, moveRules, OFFER_EVERY } from './moves.mjs';
import { finish } from './grow.mjs';
import { ACCENT_CAP, TONE_SHARE, STYLE, examples } from './style.mjs';

export const SIZE = 16;
const RETRY_MINUTES = [5, 15, 60]; // between failed jobs; then every hour
export const MODELS = { hatch: 'opus', evolve: 'opus', move: 'sonnet' }; // per job; drawing needs the bigger model, and each stage is drawn once
// Silhouette overlap with the old form scaled up: related, but it must really change. Later stages fill more of their
// canvas, so big shapes overlap more by nature; the limit loosens a little per stage.
export const RESEMBLE = { min: 0.25, max: { 2: 0.75, 3: 0.8, 4: 0.85, 5: 0.85 } };
const STALE_MINUTES = 10;          // a "running" job older than this is assumed dead
export const needsDesign = (d) => !d.retired && (d.status === 'hatching' || (d.status === 'hatched' && !d.creature));
export const needsEvolution = (d) => !d.retired && d.status === 'hatched' && !!d.creature && !!d.evolving;
export const SIZES = { 1: 16, 2: 20, 3: 24, 4: 28, 5: 32 }; // canvas per stage (32 is the most the editor shows at full size)
export const FINAL_STAGE = Math.max(...Object.keys(SIZES).map(Number));
export const needsMove = (d) => !d.retired && !d.stashed && d.status === 'hatched' && !!d.creature && d.offer?.status === 'queued';
// Signature moves must deal damage; older ones that don't (a shield, a heal) get reworked once.
export const needsSignatureFix = (d) => !d.retired && d.status === 'hatched' && !!d.creature && !!d.moves?.some((m) => m.signature && m.kind !== 'hit');
const jobFor = (d) => (needsDesign(d) ? 'hatch' : needsEvolution(d) ? 'evolve' : needsMove(d) ? 'move' : needsSignatureFix(d) ? 'signature' : null);

// ---------- finding the claude CLI (the background agent doesn't load shell profiles) ----------
export function findClaude() {
  const saved = readJSON(P.install, {})?.claudePath;
  const candidates = [saved, join(HOME, '.claude', 'local', 'claude'), join(HOME, '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude', '/usr/local/bin/claude', join(HOME, '.npm-global', 'bin', 'claude'),
    OS === 'win32' ? join(process.env.APPDATA || '', 'npm', 'claude.cmd') : null].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  try { return execFileSync(OS === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim() || null; }
  catch { return null; }
}

// ---------- context: aggregates only, never file names or code ----------
const LANG = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', py: 'Python', rs: 'Rust',
  go: 'Go', rb: 'Ruby', java: 'Java', cs: 'C#', c: 'C', cpp: 'C++', swift: 'Swift', kt: 'Kotlin', sql: 'SQL', md: 'Markdown',
  css: 'CSS', scss: 'CSS', html: 'HTML', json: 'JSON', yml: 'YAML', yaml: 'YAML', sh: 'Shell', vue: 'Vue', svelte: 'Svelte' };
const surfaceOf = (e) => (e.src === 'editor' ? e.app || 'editor' : e.src === 'claude-code' ? 'claude-code' : e.src === 'git' ? 'git' : null);
const SURFACE = { 'claude-code': 'Claude Code', cursor: 'Cursor', vscode: 'VS Code', git: 'git commits' };

function eventsBetween(from, to) {
  const out = [];
  if (!existsSync(P.events)) return out;
  const [fm, tm] = [from.slice(0, 7), to.slice(0, 7)];
  for (const f of readdirSync(P.events).filter((x) => x.endsWith('.jsonl') && x.slice(0, 7) >= fm && x.slice(0, 7) <= tm).sort())
    for (const line of readFileSync(join(P.events, f), 'utf8').split('\n')) {
      if (!line) continue;
      try { const e = JSON.parse(line); if (e.t >= from && e.t <= to) out.push(e); } catch {}
    }
  return out;
}

export function buildContext(state, d) {
  const evolving = needsEvolution(d);
  const since = evolving ? (d.forms?.at(-1)?.designedAt || d.hatch?.at || d.createdAt) : d.createdAt;
  const until = evolving ? new Date().toISOString() : d.hatch?.at || new Date().toISOString();
  const evs = eventsBetween(since, until).filter((e) => e.src !== 'agent' && matches(d.space, e));
  const bySurface = {}, hours = { morning: 0, afternoon: 0, evening: 0, night: 0 }, langs = {};
  let typed = 0, bulk = 0, commits = 0;
  for (const e of evs) {
    const s = SURFACE[surfaceOf(e)]; if (s) bySurface[s] = (bySurface[s] || 0) + 1;
    const h = new Date(e.t).getHours();
    hours[h >= 5 && h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 22 ? 'evening' : 'night']++;
    if (e.src === 'editor' && e.kind === 'edit') e.mode === 'bulk' ? bulk++ : typed++;
    if (e.src === 'git') commits++;
    const l = e.file && LANG[extname(e.file).slice(1).toLowerCase()]; if (l) langs[l] = (langs[l] || 0) + 1;
  }
  const share = (o) => { const t = Object.values(o).reduce((a, b) => a + b, 0) || 1; return Object.fromEntries(Object.entries(o).filter(([, v]) => v).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, `${Math.round((v / t) * 100)}%`])); };

  // Theme at the moment of the stage change: tool -> its tool; repo -> the surface the hatching activity came from (or,
  // when evolving, where it was worked on lately); starter -> no theme tint, but what was active shapes the design.
  let theme = null, active = null;
  const hatchSurface = d.hatch?.surface;
  const themeFor = (surf) => {
    if (surf === 'cursor' || surf === 'vscode') { const t = editorThemes()[surf]; if (t?.accent) return { surface: SURFACE[surf], theme: t.theme, kind: t.kind, accent: t.accent }; }
    const c = claudeTheme(); return { surface: 'Claude Code', theme: c.theme, kind: c.kind, accent: c.accent };
  };
  if (d.space.type === 'tool') theme = themeFor('claude-code');
  else if (d.space.type === 'repo') {
    const recent = [...evs].reverse().map(surfaceOf).find((x) => x && x !== 'git');
    theme = themeFor(evolving ? recent : hatchSurface === 'git' ? recent : hatchSurface);
  }
  if (d.kind === 'starter') {
    const recent = eventsBetween(new Date(Date.parse(until) - 10 * 60000).toISOString(), until);
    active = { editorOpen: recent.some((e) => e.src === 'editor'), claudeCode: recent.some((e) => e.src === 'claude-code'),
               inRepo: recent.some((e) => e.src === 'git' || ((e.cwd || e.root) && existsSync(join(e.cwd || e.root, '.git')))),
               surfaces: [...new Set(recent.map(surfaceOf).filter(Boolean).map((s) => SURFACE[s]))] };
  }

  // Seeded hints keep two devmons with similar context from converging on the same design.
  const r = rng(d.seed ^ 0x5bd1e995);
  const pick = (a) => a[Math.floor(r() * a.length)];
  return {
    space: { kind: d.kind === 'starter' ? 'starter (all activity)' : d.space.type, name: d.kind === 'starter' ? 'Starter' : d.space.label, element: d.space.element || 'Normal' },
    incubation: { activeMinutes: Math.min(d.minutes || 0, 30), signalsBySurface: share(bySurface), timeOfDay: share(hours),
                  editing: typed + bulk ? { typed: `${Math.round((typed / (typed + bulk)) * 100)}%`, bulkPastesOrAI: `${Math.round((bulk / (typed + bulk)) * 100)}%` } : 'no editor typing',
                  languages: share(langs), commits },
    themeAtHatch: theme, activeAtHatch: active,
    hints: { symmetry: pick(['mirror symmetric', 'mirror symmetric', 'mostly symmetric with one asymmetric detail', 'asymmetric (side view or turned pose)']),
             silhouette: pick(['tall', 'wide', 'round', 'long and low', 'compact', 'top-heavy']),
             pose: pick(['standing', 'floating', 'perched', 'coiled', 'mid-step', 'curled up']) },
    takenNames: state.devmons.filter((x) => x.id !== d.id && x.name).map((x) => x.name),
    keepName: d.name || null,
    size: evolving ? SIZES[d.evolving.to] : SIZES[1],
    // apps wear their own colour; everyone else gets one picked for the creature, once, and keeps it when it evolves
    wantColors: d.space.type !== 'app' && !d.tint?.own && !(evolving && d.kind === 'starter'),
    takenColors: state.devmons.filter((x) => x.id !== d.id && x.tint?.own).map((x) => x.tint.accent),
    wantTrait: d.kind === 'starter', // the starter's traits are named by the design call from its broad patterns
    essence: d.essence ?? null, wantEssence: !d.essence, // abstract theme from activity; guides every stage, written once
    signatureLevel: evolving ? Math.max(1, d.level || 1) : 1, previousSignature: evolving ? d.moves?.find((m) => m.signature) ?? null : null,
    ...(evolving ? { evolve: { fromStage: d.stage || 1, toStage: d.evolving.to, previousType: d.creature.type, previousGrid: d.creature.grid,
      traits: d.traits || [], strongestStat: d.stats ? Object.entries(d.stats).sort((a, b) => b[1] - a[1])[0][0].toUpperCase() : null } } : {}),
  };
}

export function prompt(ctx, feedback = null) {
  const N = ctx.size || SIZE, ev = ctx.evolve;
  const shown = ev ? { ...ctx, evolve: { ...ev, previousGrid: undefined } } : ctx;
  const essence = ctx.essence
    ? `Its essence, distilled from how its space is worked: concept "${ctx.essence.concept}"; motifs ${ctx.essence.motifs.join(', ')}; growth: ${ctx.essence.growth}`
    : 'It has no essence yet: first distill one from the activity below (see "essence" in the reply).';
  const head = ev
    ? `You are evolving a pixel-art creature for devmon, a game where a developer's real coding activity grows a unique creature.

${essence}

Evolve this ${ev.previousType} from stage ${ev.fromStage} to stage ${ev.toStage}, on a ${N}x${N} canvas (its current form is ${ev.previousGrid.length}x${ev.previousGrid.length}). Grow it along its essence, pushed further by what the activity since its last stage shows, its traits (${ev.traits.join(', ') || 'none yet'}) and its strongest stat (${ev.strongestStat}). This is growing up, not getting bigger: its silhouette and body plan should change in a way that expresses the essence and that recent activity. Nothing is prescribed: no particular body parts or features are expected; invent what fits this creature and no other.

What must carry over, so a player knows it is the same creature: its face (the look and spacing of its eyes), its marking style, and how it uses its colour roles. What must NOT carry over: its old silhouette. A copy or an inflated version of the old shape is rejected.

Its current form, for reference only (same role letters as below):
${ev.previousGrid.join('\n')}

Activity since its last stage:
${JSON.stringify(shown, null, 2)}`
    : `You are designing a pixel-art creature for devmon, a game where a developer's real coding activity hatches a unique creature.

${essence} Then design ONE original creature (never based on an existing franchise character, mascot or logo) that embodies that essence, from this context:
${JSON.stringify(ctx, null, 2)}

The theme can colour its character too (a dark theme or late-night work suggests something nocturnal). The game applies colours itself, so you paint ROLES, not colours.`;
  return `${head}
${ctx.wantEssence ? '\nThe essence: a concept (one line, a metaphor for how this space is worked), 2-4 motifs (abstract: textures, materials, behaviours, rhythms, never body parts) and growth (one sentence: how this creature would mature if these habits continue). Derive it from the numbers, so it fits this developer and no one else.\n' : ''}
${ctx.keepName ? `Its name is already "${ctx.keepName}": ${ev ? 'keep it' : 'design a creature that fits that name'}, and return that name unchanged.${ev ? ' Its type may change to reflect the evolution.' : ''}` : 'Give it an original name of 3-14 letters that is not in takenNames.'}
${ctx.wantColors ? `Also pick its two colours as hex codes: "body" (its main colour; the game makes the highlight, shadow and outline from it) and "accent" (the prop and markings, painted "a"). Choose what this creature would really be, from what it is and its essence, not a default. The theme colour above is only a hint, and matching it is no reason to pick a colour. The two must be clearly different hues.${ctx.takenColors.length ? ` Its body must not look like the colours other devmons already have: ${ctx.takenColors.join(', ')}.` : ''}` : ''}
${ctx.wantTrait ? 'Also give it one trait: a short neutral name (1-3 words) for a pattern clearly shown by the numbers above, and the number that shows it.' : ''}
${ctx.previousSignature ? `Also evolve its signature move "${ctx.previousSignature.name}" (${ctx.previousSignature.kind}, scales with ${ctx.previousSignature.stat}): same idea, grown stronger, and it must deal damage; it may keep or change its name.` : 'Also give it a signature move that fits what this creature is.'}
${moveRules(ctx.signatureLevel, true)}

${STYLE}

${examples(N)}

Before you answer, review your grid against the house style and the rules below: can you name it from the outline, does each part have its own tone, is there one clear face, does the prop read, can any marking be mistaken for an eye? Fix anything that fails, then reply.

Reply with ONLY a JSON object: no prose, no code fences.
{${ctx.wantEssence ? '"essence": {"concept": "<one line>", "motifs": ["<2-4 abstract motifs>"], "growth": "<one sentence>"}, ' : ''}${ev ? '"changes": ["<how the essence and the recent activity reshape it, decided before drawing: at least two>"], ' : ''}"type": "<2-3 words naming the kind of creature>", "name": "<name>", "description": "<one short sentence>", "grid": ["<${N} chars>", ... ${N} rows]${ctx.wantTrait ? ', "trait": {"name": "<1-3 words>", "evidence": "<the number that shows it>"}' : ''}, "signatureMove": <a move>${ctx.wantColors ? ', "colors": {"body": "#rrggbb", "accent": "#rrggbb"}' : ''}}

Grid rules:
- exactly ${N} strings of exactly ${N} characters (an empty row is "${'.'.repeat(N)}"; count every row), using only: . (empty) o (outline) b (body) l (highlight) s (shadow) a (accent markings) e (eye)
- it must read as a creature with one clear face: 1-${eyeCap(N)} "e" eye pixels inside the body${N > SIZE ? ' (on this bigger canvas each eye can be 2 pixels wide)' : ''}
- one connected shape, enclosed by "o" outline pixels; no stray pixels
- leave the outer border (first and last row, first and last column) empty
- light comes from above: where a part is plain body, "l" just inside its top edge and "s" just inside its bottom edge
- "a" is for the prop and small markings: at most ${accentCap(N)} pixels, and at most 4 of them touching an eye (cheeks, a beak)
${ev ? '' : `- follow the hints: ${ctx.hints.symmetry}, ${ctx.hints.silhouette} silhouette, ${ctx.hints.pose}`}${feedback ? `\n\nYour previous attempt was rejected: ${feedback}. Fix exactly those problems.` : ''}`;
}

// ---------- validation ----------
export function parseReply(text) {
  const s = String(text).replace(/```(?:json)?/g, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no JSON object in the reply');
  return JSON.parse(s.slice(a, b + 1));
}
const scale = (N) => (N / SIZE) ** 2;
export const accentCap = (N) => ACCENT_CAP[N] ?? Math.round((12 * N) / SIZE);
export const eyeCap = (N) => Math.round(4 * scale(N)); // bigger canvases draw bigger eyes: 4, 6, 9, 16
// How much of the old silhouette, scaled up, the new one covers (intersection over union of filled pixels).
export function overlap(prev, next) {
  const P = prev.length, N = next.length; let inter = 0, union = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const a = prev[Math.floor((y * P) / N)][Math.floor((x * P) / N)] !== '.', b = next[y][x] !== '.';
    if (a && b) inter++; if (a || b) union++;
  }
  return union ? inter / union : 0;
}
// Big canvases make exact counting hard: a row or two comes back a character long or short. Small slips that only
// touch empty pixels are repaired (rows off by up to 2, up to 2 rows too many or too few); anything else is left for
// the validator to reject.
export function normalizeGrid(g, N) {
  if (!Array.isArray(g) || !g.every((r) => typeof r === 'string')) return g;
  let rows = g.map((r) => {
    if (r.length === N) return r;
    if (r.length < N && r.length >= N - 2) return r + '.'.repeat(N - r.length);
    if (r.length > N && r.length <= N + 2 && /^\.*$/.test(r.slice(N))) return r.slice(0, N);
    if (r.length > N && r.length <= N + 2 && /^\.*$/.test(r.slice(0, r.length - N))) return r.slice(r.length - N);
    return r;
  });
  const blank = '.'.repeat(N);
  while (rows.length > N && rows.length <= N + 2 && /^\.*$/.test(rows.at(-1))) rows = rows.slice(0, -1);
  while (rows.length > N && rows.length <= N + 2 && /^\.*$/.test(rows[0])) rows = rows.slice(1);
  while (rows.length < N && rows.length >= N - 2) rows = rows.length % 2 ? [...rows, blank] : [blank, ...rows];
  return rows;
}
export function validate(c, ctx) {
  const errs = [], SZ = ctx.size || SIZE;
  if (!c || typeof c !== 'object') return ['reply is not an object'];
  if (typeof c.type !== 'string' || !c.type.trim()) errs.push('missing "type"');
  const name = String(c.name || '').trim();
  if (ctx.keepName) { if (name !== ctx.keepName) errs.push(`name must stay "${ctx.keepName}"`); }
  else if (!/^[\p{L}\p{N}][\p{L}\p{N} '\-]{1,19}$/u.test(name)) errs.push('name must be 2-20 letters, numbers, spaces, hyphens or apostrophes');
  else if (ctx.takenNames.some((t) => t.toLowerCase() === name.toLowerCase())) errs.push(`name "${name}" is taken`);
  const g = c.grid;
  if (!Array.isArray(g) || g.length !== SZ || g.some((r) => typeof r !== 'string' || r.length !== SZ)) return [...errs, `grid must be ${SZ} strings of ${SZ} characters`];
  if (g.some((r) => [...r].some((ch) => !ROLES.includes(ch)))) errs.push(`grid may only use the characters ${ROLES}`);
  if (/[^.]/.test(g[0] + g[SZ - 1] + g.map((r) => r[0] + r[SZ - 1]).join(''))) errs.push('the outer border must be empty');
  const cells = []; g.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== '.') cells.push([x, y]); }));
  const eyes = cells.filter(([x, y]) => g[y][x] === 'e');
  if (eyes.length < 1 || eyes.length > eyeCap(SZ)) errs.push(`needs 1-${eyeCap(SZ)} eye pixels (has ${eyes.length})`);
  const body = cells.filter(([x, y]) => 'blsa'.includes(g[y][x])).length;
  if (body < 30 * scale(SZ)) errs.push(`too small to read as a creature (${body} body pixels; aim for ${Math.round(50 * scale(SZ))}-${Math.round(110 * scale(SZ))})`);
  if (cells.filter(([x, y]) => g[y][x] === 'o').length < 12 * (SZ / SIZE)) errs.push('needs a full outline');
  // one connected shape (4-neighbour), allowing a stray-free 2% tolerance
  if (cells.length) {
    const key = (x, y) => `${x},${y}`, filled = new Set(cells.map(([x, y]) => key(x, y))), seen = new Set([key(...cells[0])]), q = [cells[0]];
    while (q.length) { const [x, y] = q.pop(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = key(x + dx, y + dy); if (filled.has(k) && !seen.has(k)) { seen.add(k); q.push([x + dx, y + dy]); } } }
    if (seen.size < cells.length * 0.98) errs.push('must be one connected shape with no stray pixels');
  }
  // parts need their own tones: a creature that is nearly all plain body reads as a blob
  const tones = cells.filter(([x, y]) => 'ls'.includes(g[y][x])).length;
  if (body && tones / body < TONE_SHARE) errs.push(`too flat: only ${Math.round((tones / body) * 100)}% of the body is "l" or "s"; give whole parts their own tone (at least ${Math.round(TONE_SHARE * 100)}%)`);
  // markings: capped, and only a few near an eye, so they can't read as a second face
  const accents = cells.filter(([x, y]) => g[y][x] === 'a');
  if (accents.length > accentCap(SZ)) errs.push(`too many accent pixels (${accents.length}; at most ${accentCap(SZ)})`);
  if (accents.filter(([x, y]) => eyes.some(([ex, ey]) => Math.abs(ex - x) <= 1 && Math.abs(ey - y) <= 1)).length > 4) errs.push('at most 4 accent pixels may touch an eye');
  // eyes must sit inside the body, not on its edge
  for (const [x, y] of eyes) if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => g[y + dy]?.[x + dx] === '.' || g[y + dy]?.[x + dx] === undefined)) { errs.push('eyes must sit inside the body, not on its edge'); break; }
  if (ctx.evolve?.previousGrid) {
    const o = overlap(ctx.evolve.previousGrid, g);
    if (o < RESEMBLE.min) errs.push('it is unrecognisable: keep its face, marking style and colour roles');
    const most = RESEMBLE.max[ctx.evolve.toStage] ?? 0.75;
    if (o > most) errs.push(`its silhouette barely changed (${Math.round(o * 100)}% the same as the old shape scaled up): grow a new body plan from its essence`);
    if (!Array.isArray(c.changes) || c.changes.filter((x) => String(x).trim()).length < 2) errs.push('list at least two planned "changes" before the grid');
  }
  for (const e of validateMove(c.signatureMove, ctx.signatureLevel || 1, true)) errs.push(`signatureMove: ${e}`);
  if (ctx.wantEssence) {
    const e = c.essence;
    if (!(e && typeof e.concept === 'string' && e.concept.trim() && Array.isArray(e.motifs) && e.motifs.filter((m) => String(m).trim()).length >= 2 && typeof e.growth === 'string' && e.growth.trim()))
      errs.push('include "essence" with a concept, 2-4 motifs and a growth sentence');
  }
  if (ctx.wantColors) {
    const [b, a] = ['body', 'accent'].map((k) => (/^#[0-9a-f]{6}$/i.test(c.colors?.[k] || '') ? hexToHsl(c.colors[k]) : null)), apart = (x, y) => Math.min(Math.abs(x[0] - y[0]), 360 - Math.abs(x[0] - y[0]));
    if (!b || !a) errs.push('include "colors" with "body" and "accent" as #rrggbb');
    else {
      if (a[1] < 0.25) errs.push('the accent colour is too grey to stand out');
      if (b[1] > 0.2 && apart(a, b) < 35) errs.push('the body and accent colours are too alike; use clearly different hues');
      const same = (ctx.takenColors || []).find((t) => { const h = hexToHsl(t); return h && h[1] > 0.2 && b[1] > 0.2 && apart(h, b) < 18; });
      if (same) errs.push(`the body colour is too close to ${same}, which another devmon has; pick a different hue`);
    }
  }
  if (ctx.wantTrait && !(c.trait && /^[\p{L} '\-]{2,30}$/u.test(String(c.trait.name || '').trim()) && String(c.trait.evidence || '').trim())) errs.push('include "trait" with a short name and the number that shows it');
  return errs;
}

// ---------- one design: up to 3 calls, each retry told what was wrong ----------
function callClaude(bin, text, model = 'sonnet') {
  mkdirSync(P.ide, { recursive: true }); // an empty working folder: the design call never needs a project
  return new Promise((resolve, reject) => {
    const env = { ...process.env, DEVMON_DISABLE: '1', PATH: [dirname(NODE), dirname(bin), process.env.PATH].filter(Boolean).join(OS === 'win32' ? ';' : ':') };
    // No stdin at all (like < /dev/null): newer claude CLIs wait for piped input otherwise, then fail.
    const child = spawn(bin, ['-p', text, '--model', model, '--output-format', 'text'], { env, cwd: P.ide, stdio: ['ignore', 'pipe', 'pipe'], shell: /\.cmd$/i.test(bin) });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 240000);
    child.stdout.on('data', (c) => { out += c; if (out.length > 4 << 20) child.kill('SIGTERM'); });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`claude failed: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) return resolve(out);
      // report the real reason: claude prints some failures (login, limits, model access) on stdout, not stderr
      const lines = (t) => t.split('\n').map((l) => l.trim()).filter((l) => l && !/no stdin data received|redirect stdin explicitly/i.test(l));
      const why = lines(err).pop() || lines(out).slice(-2).join(' ').slice(0, 300);
      reject(new Error(`claude failed: ${why || (code === 0 ? 'empty reply' : `exit code ${code}`)}${why && code ? ` (exit code ${code})` : ''}`));
    });
  });
}
export async function design(state, d, call = callClaude) {
  const bin = findClaude();
  if (!bin && call === callClaude) throw new Error("couldn't find the claude command; run /devmon setup from Claude Code");
  const ctx = buildContext(state, d);
  let feedback = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reply = await call(bin, prompt(ctx, feedback), ctx.evolve ? MODELS.evolve : MODELS.hatch); // a failing claude command ends the job; the retry schedule takes over
    let c;
    try { c = parseReply(reply); } catch (e) { feedback = e.message; continue; }
    if (c && typeof c === 'object') c.grid = normalizeGrid(c.grid, ctx.size || SIZE);
    if (ctx.evolve && Array.isArray(c?.grid) && c.grid.length === ctx.size && c.grid.every((r) => typeof r === 'string' && r.length === ctx.size)) c.grid = finish(c.grid); // close the outline, light the top, shade the bottom
    const errs = validate(c, ctx);
    if (!errs.length) return { creature: { type: c.type.trim().toLowerCase(), description: String(c.description || '').trim().slice(0, 200), grid: c.grid },
                               name: String(c.name).trim(), trait: c.trait ? String(c.trait.name).trim() : null, colors: ctx.wantColors ? { accent: c.colors.body.toLowerCase(), spot: c.colors.accent.toLowerCase(), own: true, from: 'design' } : null,
                               signature: cleanMove(c.signatureMove, ctx.signatureLevel || 1, true),
                               essence: c.essence ? { concept: String(c.essence.concept).trim().slice(0, 160), motifs: c.essence.motifs.map((m) => String(m).trim().slice(0, 60)).filter(Boolean).slice(0, 4), growth: String(c.essence.growth).trim().slice(0, 240) } : null, ctx };
    feedback = errs.join('; ');
  }
  throw new Error(`design rejected 3 times (${feedback})`);
}

// ---------- move offers: one new move every 5 levels, invented for this devmon ----------
export function movePrompt(state, d, feedback = null) {
  const level = d.offer.level, form = d.forms?.find((f) => f.stage === d.stage) ?? d.creature;
  const since = d.offer.since || d.hatch?.at || d.createdAt, ctx = buildContext(state, { ...d, evolving: null });
  const recent = eventsBetween(since, new Date().toISOString()).filter((e) => e.src !== 'agent' && matches(d.space, e));
  const counts = recent.reduce((a, e) => { const k = e.src === 'git' ? 'commits' : e.kind === 'PostToolUse' ? 'agent edits' : e.src === 'editor' ? 'typing' : e.src === 'folder' ? 'note edits' : e.kind === 'tokens' ? 'agent sessions' : null; if (k) a[k] = (a[k] || 0) + 1; return a; }, {});
  return `You are inventing a battle move for ${d.name}, a ${form.type} (devmon, a game where a developer's coding activity grows a creature). It is Lv.${level}, element ${d.space.element || 'Normal'}, traits ${(d.traits || []).join(', ') || 'none'}, strongest stat ${d.stats ? Object.entries(d.stats).sort((a, b) => b[1] - a[1])[0][0].toUpperCase() : 'none'}.
What it has been up to lately: ${JSON.stringify(counts)}; time of day ${JSON.stringify(ctx.incubation.timeOfDay)}; languages ${JSON.stringify(ctx.incubation.languages)}.
Its current moves: ${(d.moves || []).map((m) => `${m.name} (${m.kind})`).join(', ') || 'only its signature'}. Make this one different from them, and let its name and effect reflect the recent activity and the creature.
${moveRules(level)}
Reply with ONLY the move's JSON object.${feedback ? `\n\nYour previous attempt was rejected: ${feedback}. Fix exactly those problems.` : ''}`;
}
export async function designMove(state, d, call = callClaude) {
  const bin = findClaude();
  if (!bin && call === callClaude) throw new Error("couldn't find the claude command; run /devmon setup from Claude Code");
  const taken = (d.moves || []).map((m) => m.name);
  let feedback = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reply = await call(bin, movePrompt(state, d, feedback), MODELS.move);
    let m; try { m = parseReply(reply); } catch (e) { feedback = e.message; continue; }
    const errs = validateMove(m, d.offer.level, false, taken);
    if (!errs.length) return cleanMove(m, d.offer.level);
    feedback = errs.join('; ');
  }
  throw new Error(`move rejected 3 times (${feedback})`);
}
// Rework a signature move that doesn't deal damage into one that does, keeping its idea (and its name if it fits).
export function signaturePrompt(d, feedback = null) {
  const sig = d.moves.find((m) => m.signature), form = d.forms?.find((f) => f.stage === d.stage) ?? d.creature, level = Math.max(1, d.level || 1);
  return `You are inventing a battle move for ${d.name}, a ${form.type} (devmon, a game where a developer's coding activity grows a creature). Its signature move "${sig.name}" (${sig.kind}${sig.description ? `: ${sig.description}` : ''}) can't deal damage, but every devmon's signature move must. Rework it into a damaging move with the same idea and feel; keep the name if it still fits.
${moveRules(level, true)}
Reply with ONLY the move's JSON object.${feedback ? `\n\nYour previous attempt was rejected: ${feedback}. Fix exactly those problems.` : ''}`;
}
export async function designSignature(d, call = callClaude) {
  const bin = findClaude();
  if (!bin && call === callClaude) throw new Error("couldn't find the claude command; run /devmon setup from Claude Code");
  const level = Math.max(1, d.level || 1), taken = d.moves.filter((m) => !m.signature).map((m) => m.name);
  let feedback = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const reply = await call(bin, signaturePrompt(d, feedback), MODELS.move);
    let m; try { m = parseReply(reply); } catch (e) { feedback = e.message; continue; }
    const errs = validateMove(m, level, true, taken);
    if (!errs.length) return cleanMove(m, level, true);
    feedback = errs.join('; ');
  }
  throw new Error(`signature move rejected 3 times (${feedback})`);
}
// Called by refreshLevels: queue an offer whenever the level crosses a new multiple of 5. An unanswered offer expires
// when the next one arrives.
export function queueOffers(d) {
  if (d.stashed || d.status !== 'hatched' || !d.creature) return false;
  const at = Math.floor((d.level || 1) / OFFER_EVERY) * OFFER_EVERY;
  if (at < OFFER_EVERY || at <= (d.lastOfferLevel || 0) || at <= (d.offer?.level || 0)) return false;
  if (d.offer?.status === 'ready') (d.history ??= []).push({ t: new Date().toISOString(), kind: 'offerExpired', move: d.offer.move.name });
  d.offer = { level: at, status: 'queued', since: d.offer?.since || new Date().toISOString() };
  d.lastOfferLevel = at;
  return true;
}

// ---------- background jobs ----------
export function dueForDesign(d, now = Date.now()) {
  if (!jobFor(d)) return false;
  const j = d.design || {};
  if (j.status === 'running' && now - Date.parse(j.startedAt) < STALE_MINUTES * 60000) return false;
  if (j.status === 'retry' && now < Date.parse(j.nextAt)) return false;
  return true;
}
export { jobFor };
export const retryDelay = (attempts) => (RETRY_MINUTES[attempts - 1] ?? 60) * 60000;
export function startDueDesigns(state, worker = fileURLToPath(new URL('../design-worker.mjs', import.meta.url))) {
  const started = [];
  for (const d of state?.devmons ?? []) {
    if (!dueForDesign(d)) continue;
    const child = spawn(NODE, [worker, d.id], { detached: true, stdio: 'ignore', env: { ...process.env, DEVMON_DISABLE: '1' } });
    child.unref();
    started.push(d.id);
  }
  return started;
}
