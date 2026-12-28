# devmon

A pixel creature that hatches and levels up from your local coding activity. Everything stays on your machine.

## Use (Claude Code)

| Command | What it does |
|---|---|
| `/devmon` | Shows your active devmon (or tells you to run setup) |
| `/devmon setup` | Picks your GitHub username, shows every system change, applies after you confirm, creates Egg 0 |
| `/devmon doctor` | Checks hooks, the background agent and recent events, with fixes |
| `/devmon rename <name>` | Renames your active devmon (hatched devmons only) |
| `/devmon uninstall` | Removes hooks and the agent; keeps your devmons unless you ask to purge |
| `/devmon reset` | Starts over with a fresh starter egg; deletes devmons and history, keeps everything installed |
| `/devmon spaces` | Lists spaces you can give an egg from here (this repo, Claude Code, apps), with reasons when one can't be tracked |
| `/devmon new` / `/devmon new <here or name>` | Creates an egg for a space. Run it from inside the repo you want; other repos by name are refused |
| `/devmon eggs` | Your eggs: minutes toward 30, cracks, and whether the space is live right now |
| `/devmon statusline [on\|off]` | Shows the active devmon in colour at the bottom of Claude Code (keeps your existing status line) |
| `/devmon switch <devmon>` | Makes a devmon (or egg) your active one, by name, `Egg N`, or space name |
| `/devmon ide` / `ide install` / `ide uninstall` | The VS Code and Cursor extension: see below |

Eggs hatch on their own after 30 active minutes in their space. Claude Code designs each one's creature and name in
the background from how you worked while it incubated (aggregates only), using the theme of the moment.
Minutes past 30 carry into leveling.

By hand: type `devmon <command>` in any terminal (setup installs it in `~/.local/bin`). You get full colour, and
commands that change things ask first (`[y/N]`, numbered menus; add `--yes` to accept). In Claude Code the same
commands are `/devmon <command>`, with the art drawn in shade blocks.

## What setup changes
- **Git:** global `core.hooksPath` -> `~/.devmon/git-hooks`. Your repos' own hooks still run through it.
  Repos with their own hooks path (Husky) bypass it; `doctor` tells you when you're in one.
- **Claude Code:** adds hooks to `~/.claude/settings.json` (backed up first in `~/.devmon/backups`).
- **Background agent:** always on (launchd on macOS, a systemd user service on Linux, a login task on Windows). It
  ticks every minute and watches folder devmons, dev servers and (macOS) Claude Desktop keystrokes.
- Moves `.env` from this folder to `~/.devmon/.env`.

Only counts and file paths are logged, never code or commit messages. Pause any commit's tracking with
`DEVMON_DISABLE=1 git commit ...`.

## Editor extension (VS Code and Cursor)
`/devmon ide install` builds `extension/` into a `.vsix` (our own script; no Marketplace, no account, no network) and
installs it with the editor's own command-line tool. Reload the window afterwards. It adds:
- a devmon tab in the activity bar: your active devmon animated in full colour, plus your other devmons (click to switch,
  drag to reorder), a compact view, and a **Create devmon** button
- a daily check for new versions, installed only when you click Update
- a status bar item, hatch notifications, and naming in the editor
- the typing and saving sensor: edits inside a repo move that repo's egg and the starter (counts and paths only)
- your theme's colours, so eggs created from that editor are tinted with them (captured once, at creation)

Re-running `/devmon ide install` updates it. `/devmon uninstall` removes it too.

## Files
- `scripts/devmon.mjs`: the CLI. `scripts/lib/`: paths, state, art (shared with the editor), terminal look, installer,
  spaces, surfaces and theme tints, incubator (active minutes), status line text, editor extension builder.
- `scripts/hooks/`: git and Claude Code event handlers. `scripts/agent.mjs`: the background agent (heartbeat + minutes).
- `scripts/statusline.mjs`: the Claude Code status line. `scripts/design-worker.mjs`: designs one creature in the
  background (log: `~/.devmon/logs/design.log`). `extension/`: the VS Code / Cursor extension source.
- `scripts/snapshot.mjs`: GitHub-snapshot prototype, kept for battles later.
- `references/design.md`: all design decisions and the roadmap.

## Token (optional, for snapshot.mjs)
Put `GITHUB_TOKEN=...` in `~/.devmon/.env`. Never commit a token or paste it into chat.
