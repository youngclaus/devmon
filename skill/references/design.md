# devmon design

The source of truth for decisions, kept in sync with the "devmon roadmap" Claude Doc. **Open** marks undecided items.

## Core model
- Every devmon is created by the user and bound to a **space**. A space is a filter over the event log.
- **Spaces may overlap.** One action can feed several devmons, because each measures a different thing:
  Claude Code editing my-app feeds both the Claude Code devmon and the my-app devmon; a manual
  edit in my-app feeds only my-app; Claude Code in another repo feeds only Claude Code.
- Space kinds: **tool with hooks** (Claude Code), **repo**, **folder** (an Obsidian vault), **app** (Claude Desktop).
- Every unstashed devmon levels in the background from its own space. **One is active**: the one shown by
  `/devmon`, the status line and the editor, and the one that battles.
- Anchors: GitHub username (seeds looks) + local activity (drives growth). Local only, no community features.
- **Two front doors:** every command works as `/devmon <cmd>` in Claude Code and as `devmon <cmd>` in a terminal;
  both run the same CLI (see Front doors).
- **No permissions, prompts or extra windows.** Installed, run and managed from the terminal. A space whose sensor
  would need an OS permission is never offered. Exception: macOS's one-time "Background Items Added" notice when
  setup installs the background agent (accepted).

## Starter (Egg 0)
- Created by setup; permanent (can't be stashed). Its space is **broad activity**, never scoped metrics.
- Not theme-tinted: keeps its own seeded colours. Its design uses what was active at the moment (IDE open, in a
  repo, terminal only).
- XP from any active minute, overall streak, breadth across spaces, and other devmons' **milestones**
  (egg +20, hatch +50, level-up +10, evolution +100), never their XP.
- Stats: HP total active time (+ dev server uptime), ATK breadth, DF milestones, SPD overall streak.
- Traits are broad and generated dynamically by the design call from cross-space patterns.

## Eggs
- Named by creation order: **Egg 0**, Egg 1, ... Numbers are never reused. Eggs can't be named, renamed or stashed.
- Seed = username + space + egg number, so no two devmons are ever identical, even in the same space.
- Hatches after **30 active minutes in its own space**, accumulated across sessions. Cracks at 10 and 20.

## Active minutes (strict timer)
- Only actions count, never viewing: running processes, writes, creates and deletes, keystrokes, commits,
  prompts and edits.
- No stored start times. A gap between two actions in the same space counts if it's 5 minutes or less **and** closed
  by a later action. Nothing after the last action counts (app closed, session killed, device asleep).
- The agent ticks every minute; a tick gap over 2 minutes (sleep/restart) is discarded, never backfilled.
- Claude Code: an open session (SessionStart..SessionEnd) with an action in the last 5 min, cross-checked by the
  agent seeing a `claude` process. Repo/folder: changes, commits, editor or agent activity in that path.
- Dev server minutes count only with editor/agent activity in that repo within the last 10 minutes.
- Listeners keep running when a devmon hits its daily cap; the cap only stops XP from counting.

## Phases

### 0 Setup (built)
`/devmon` (active devmon; points to setup if none), `setup`, `doctor`, `rename`, `uninstall`, `reset`.
Rename: hatched devmons only, any stage; `rename <name>` targets the active devmon.
Reset: deletes devmons, eggs, event history, egg progress and design logs, and creates a fresh Egg 0; keeps hooks,
agent, extension, status line, token and username. Each reset raises `generation` in the seed, so new devmons never
repeat old ones.

### 1 Creation (built)
`spaces`, `new`, `new <space>` (`here` or a tool/app name).
- Repo and folder spaces come only from the session's current directory (`here`); no browsing or typed paths.
- Before creating an egg, check the space is reachable; on failure, say why and create nothing.
- One unstashed devmon per space. Unlimited eggs. A new egg doesn't become active.
- Space IDs: repo = remote URL (path if none), folder = absolute path, tool/app = fixed ID.

### 2 Eggs (built)
`eggs`. At 30 active minutes an egg starts hatching (phase 3 designs it). Minutes past 30 carry into leveling.
Minutes are recomputed from the event log with a checkpoint, never kept as running counters.

### Status line (built)
`statusline` / `on` / `off`: the active devmon in colour at the bottom of Claude Code; keeps an existing status line.

### 2.5 Editor extension (built)
VS Code and Cursor; a .vsix built by our own script, installed with the editors' CLIs. `ide`, `ide install`,
`ide uninstall`, `switch <devmon>`.
- Sidebar panel (animated, full colour), status bar item, hatch notifications, naming in the editor, click to switch.
- Editor activity = typing and saving only; edits tagged typed or bulk.
- Colour: art adapts to the display's light/dark theme. Scoped devmons are tinted from the surface they were created
  from (captured once). Editor colours reach `~/.devmon/surfaces.json` from the extension; Claude Code's theme is read
  from `~/.claude/settings.json`, `~/.claude.json`, or `~/.claude/themes/<name>.json`, else Claude's orange.
- Editors launched with their own folders are separate install targets (found from running processes or given by
  hand), saved in `install.json` > `ide.targets`. The extension checks in (`~/.devmon/ide/seen/`) so `ide` and
  `doctor` can tell installed from loaded.

### Help (built)
`list`: every slash command, built and planned.

### 3 Hatchling (built; look rules added)
- At hatch a background `claude -p` call (Sonnet, the user's plan) designs the creature from: seed, activity during
  incubation (aggregates only), the theme snapshot, and seeded hints (symmetry, silhouette, pose).
- Theme source at a stage change: tool devmons = their tool's theme; repo devmons = the surface the hatching activity
  came from; starter = no tint.
- One call returns creature type, name and a 16x16 grid in roles (o outline, b body, l highlight, s shadow, a accent,
  e eye). Validator: 1-4 eyes inside the body, one connected outlined shape, empty border, at most 6 accent pixels
  never touching an eye. The prompt asks for a self-review against the look rules (one clear face, readable
  silhouette, top-left lighting, no eye-like markings) before replying. Bad replies get up to 3 tries with feedback;
  a failing `claude` command ends the job and retries at 5, 15, then 60 minutes.
- devmon's own design calls run with `DEVMON_DISABLE=1`, so they never count as the user's activity.
- Looks are evaluated only at creation, hatch and evolution.

### 4 Leveling (built)
`roster`, `show <devmon>`, `stats <devmon>`, `log <devmon>`. Engine in `scripts/lib/level.mjs`; the agent recomputes
every minute and stores level, XP and stats on each devmon. Default rates (tunable, in `RATES`): words 1 per 25
(log-scaled), note checkpoints 3 (max 15/day), dev server uptime 1 per 10 minutes, breadth 5 per extra space
(max 20/day). Typed lines and words are linear to 20 XP/day, then logarithmic.
- No level cap. XP from L to L+1 = 5 x L (Lv.50 in about a month at ~200 XP/day; Lv.100 in ~4 months).
- XP rates (tune in testing): 1 per active minute; typed lines 1 per 10 (log-scaled per day); agent edits 1 per 20
  lines x efficiency (0.5-1.5x: output per token vs the user's 30-day average); tokens 1 per 2,000 (input + output,
  cache reads excluded); commit 5 (max 10/day); active day (10+ min) 10, up to 1.5x on a 7-day streak; battles
  (see Battles). ~300 XP/day cap per devmon (applied proportionally across sources). Levels never go down.
- Whoever comes first is the starter: Egg 0, or a devmon added from a file (then setup makes no Egg 0). One from a file is a
  normal entry in state.json, with its five forms ready so evolving needs no design call (`scripts/lib/files.mjs`).
- The starter earns only from active minutes, dev server uptime, active days, breadth and milestones, never from
  scoped metrics (lines, tokens, commits, words).
- Token counts are read incrementally from session transcripts (counts only). Tokens per hour also feeds design,
  evolution and traits.
- Stats: **HP, ATK, DF, SPD**. Scoped: HP active time, ATK typed output + agent work (tokens, edits), DF commits,
  SPD active days/streaks.
- Lv.1 budget: 20 points for every devmon, 2 per stat guaranteed, 12 split by incubation activity.
- Each level-up: +1 every stat, plus 4 points split by that level's XP sources. Each evolution: +10% to the strongest
  stat. All derived from the event log, so tuning recalculates.

### 5 Evolution (built)
`form <devmon> <stage>`, `history <devmon>`. Traits in `scripts/lib/traits.mjs`; evolution jobs run through the same
background worker as hatching (`design-worker.mjs`), with `d.evolving` queued by `refreshLevels`.
- The +10% boost is applied by the level engine when a devmon reaches Lv.25/50/75/100, so it never waits on the art.
- Evolve calls get the previous form's grid as a reference; the validator scales its limits to the canvas.
- **Essence** (abstract theme): the hatch call distills how the space is worked into a concept (one-line metaphor),
  2-4 motifs (textures, materials, behaviours, rhythms, never body parts) and a growth line. Every evolution grows the
  creature along it, pushed by activity since the last stage; no features or body parts are prescribed at any stage.
  Older devmons get theirs at their next evolution. Shown in `/devmon history`.
- Evolutions keep identity (face, marking style, colour roles) and must change the silhouette: overlap with the old
  shape scaled up must be 25-75% at stage 2, up to 80% at stage 3 and 85% after (later stages fill more of their
  canvas). The old form is a reference, not a canvas. Claude plans its changes before drawing;
  a finishing pass closes the outline, lights top edges and shades bottom edges (no side stripes). Evolutions run on
  Opus (`MODELS` in `design.mjs`); markings cap at 6/8/9/12; eyes may be 2 px wide from stage 2. The editor shows every
  stage at 8 px per pixel, so evolved forms are bigger.
- Hatch trait: the strongest catalog pattern of the incubation (scoped) or the one the design call names (starter).
- At Lv.25, 50, 75 and 100 (`EVOLVE_AT` in `level.mjs`): five stages. Automatic. A background call evolves the current design (art, name, type, stage,
  traits, activity since the last stage, theme snapshot, stat shape); validated, including resemblance.
- Canvas grows: 16, 20, 24, 28, 32 (32 is the most the editor shows at full size). The terminal scales down when narrow.
- Name stays; type can change. The dominant stat can steer the form.
- Every stage's art is kept; the user can show any unlocked form. A new evolution switches to the new form.
- **Traits:** automatic, 1 at hatch, max 3; each evolution adds or swaps one (replacing the least-supported). Never
  user-edited. Scoped catalog: Night Owl, Early Bird, Weekend Warrior, Relentless, Deep Diver, Tinkerer, Committer,
  Handcrafter, Agent Whisperer, Polyglot, Always Running, Orchestrator. Starter traits are generated dynamically.

### Movesets (built)
`moves <devmon>`, `learn <devmon> <slot>`, `skip <devmon>`. Move format, cost formula and budgets in
`scripts/lib/moves.mjs` (budget = 40 + 1.2 x level; signature x1.2; a move must cost 60-105% of its budget). The
signature move comes from the hatch call and evolves in each evolve call; offers are a third background job ('move').
- **Signature moves must deal damage** (kind "hit", optionally with a status or effect); older non-damaging
  signatures are reworked once by a background job, so every devmon can attack.
`moves <devmon>`, `learn <devmon> <slot>`, `skip <devmon>`.
- One signature move (made at hatch, permanent, evolves at each evolution) + two swappable slots. All invented by
  Claude for that devmon. No type effectiveness; elements are identity and flavour only.
- A new move is offered every 5 levels. Empty slots fill automatically; otherwise learn (replacing a slot) or skip.
  Skipped or replaced moves are gone for good. Unanswered offers expire at the next offer; stashing loses a pending one.
- Mechanics from building blocks (damage, accuracy, priority, multi-hit, shield/heal, stat change, status, recoil)
  within a power budget that grows with the offer level.
- Randomness: accuracy, +/-15% damage, crits (more with SPD), multi-hit counts, status chances, speed ties.
  Statuses: Stalled, Focused, Burnout, Flow.

### Management and privacy (built)
`stash <devmon>`, `swap <devmon>`; `pause` / `resume` (privacy, separate from management).
- Stash puts a hatched devmon away and frees its space for a new egg. Eggs can't be stashed; the starter is permanent.
- Swap brings a stashed devmon back, stashing the current one; refused while the space holds an egg.
- Stashed devmons earn nothing and keep their level and forms. Stashing the active devmon switches the display to
  whatever is available, the starter last.

### Battles
`battle <github-username>`.
- 1v1, the active devmon against a wild devmon built from that user's public GitHub data (creature, name, three moves
  designed by Claude, cached a day; stats from public activity). No level scaling. The user picks a move each turn;
  a simple AI picks the opponent's. No turn limit; forfeit any time.
- Played in the editor panel when available, otherwise a full-screen terminal battle. From Claude Code without the
  editor, Claude asks for each move.
- XP: a win earns 3 x the opponent's level, a loss a quarter, a forfeit nothing; counts toward the daily cap.
- GitHub token in `~/.devmon/.env`, set from the editor panel or the file, never typed into Claude. Private
  contribution counts appear only for users who enabled them on their own profile.

### Sensors (built; macOS parts need a first run on a real Mac)
All sensors live in the always-on background agent (one background item), which reports what it's running in
`~/.devmon/daemon.json`; doctor and egg creation read it.
- **Dev servers:** running dev-server processes matched to a repo by working folder; uptime counts with nearby
  activity; adds HP to the starter and that repo's devmon; feeds Always Running.
- **Folders:** a create, edit or delete is one action; words added feed ATK (deletes are just an action); new notes and
  notes gaining links are DF checkpoints; `.obsidian/`, `.git`, `node_modules` ignored. OS file-change notifications,
  so no size limit.
- **Apps** (`scripts/lib/apps.mjs`): any installed app can get a devmon. Apps are found by scanning `/Applications`,
  `/Applications/Utilities` and `~/Applications` and reading each bundle's name and ID (cached in `~/.devmon/apps.json`);
  `/devmon apps [filter]` lists them and `/devmon new <app name>` creates an egg (name, prefix or bundle ID). Space key =
  `app:<bundle ID>` (Claude Desktop keeps `app:claude-desktop`). The agent counts keystrokes only while an app that has
  a devmon is in front; nothing about other apps is recorded. If keystrokes can't be detected, app spaces aren't
  offered. Claude Desktop is featured in `/devmon spaces`; browsers count only as whole apps (no per-site tracking).

### Front doors (built, except the full-screen battle)
- Claude Code: shaded-block art (each pixel two characters wide, `█ ▓ ▒ ░` by role, eyes and cracks as gaps, empty
  rows and columns trimmed); Claude asks confirmations and choices.
- Terminal: full colour; the CLI prompts (`[y/N]`, numbered menus; `--yes` skips) for setup, reset, uninstall
  (purge needs typing DELETE), statusline on/off, ide install/uninstall and new. Interactive mode runs the same
  plan/apply code, just with questions in between.
- Setup installs `devmon` in `~/.local/bin` (no sudo), never overwrites a `devmon` that isn't ours, and shows the
  PATH line if needed (devmon never edits shell files). Uninstall removes it; doctor checks it.

## Implementation notes (built)
- Code: `~/.claude/skills/devmon`. Data: `~/.devmon` (override `DEVMON_HOME`): `state.json`, `install.json`,
  `incubator.json`, `surfaces.json`, `events/YYYY-MM.jsonl`, `git-hooks/`, `ide/`, `logs/`, `backups/`, `.env`.
- **Git:** global `core.hooksPath` -> `~/.devmon/git-hooks`; wrappers log `post-commit`, then run the repo's own hooks
  or the previous global hooks path. Repos with a local `core.hooksPath` (Husky) bypass it; doctor warns.
- **Claude Code hooks** in `~/.claude/settings.json`: SessionStart, SessionEnd, UserPromptSubmit, Stop, PostToolUse
  (Edit|Write|MultiEdit|NotebookEdit). Backed up first; other hooks untouched.
- **Agent:** always on: launchd KeepAlive (macOS), a restarting systemd user service (Linux; replaces the old timer),
  a login task via hidden wscript (Windows). Every minute it logs a heartbeat (and whether `claude` runs: native or
  npm `claude-code/cli.js`), records dev servers, refreshes minutes and starts due designs; it also hosts the folder
  watchers and the macOS app sampler (every 10 s: front app via `lsappinfo`, seconds since the last key press via
  CoreGraphics). Setup records where `claude` is (`install.json` > `claudePath`).
- All state writes (CLI, agent, design worker) share one lock. Events store counts and paths only.

## Open
- Whether dev server uptime gets its sensor in phase 4 or later.
- Follow-ups: separate Claude Code session tracking, Husky fallback, event log rotation, Windsurf/JetBrains.

---

## Appendix: GitHub snapshot (`scripts/snapshot.mjs`, prototype for battle opponents)
Body plan from a username hash; type from top language; level and HP/ATK/DEF/SPD from public activity; data from the
REST API, GraphQL with a token, or the public HTML pages. Battles will replace its fixed body plans with Claude-designed
opponents and its stats with the HP/ATK/DF/SPD mapping above.
