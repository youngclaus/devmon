---
name: devmon
description: Run the user's devmon, a pixel creature that hatches and levels up from their local coding activity. Use for any /devmon command (no arguments, setup, doctor, rename, uninstall) and whenever the user asks to see, set up, check, rename or remove their devmon, starter egg, or devmon tracking.
---

# devmon

Each devmon belongs to one space (the starter covers broad activity; later, tools, repos and apps).
It starts as an egg, hatches after 30 active minutes in its space, then levels up. All data stays on
this machine in `~/.devmon` (Windows: `%USERPROFILE%\.devmon`).

Run everything with the CLI in this skill folder:

```bash
node ~/.claude/skills/devmon/scripts/devmon.mjs <command> --plain
```

On Windows use the same path under `%USERPROFILE%`. Always pass `--plain`: Claude's replies can't show colour, so
`--plain` draws devmons with shade blocks (`█ ▓ ▒ ░`, two characters per pixel). Paste card output verbatim inside a
```text block so the art lines up. Users can also run `devmon <command>` themselves in any terminal for full colour.

## Commands (phases 0-5, movesets, management)

The user's text after `/devmon` is the command.

| User types | Do |
|---|---|
| `/devmon` | Run with no command. Show the card. If it says there's no devmon yet, relay that line as is. |
| `/devmon setup` | Follow **Setup** below. Never skip a confirmation. |
| `/devmon doctor` | Run `doctor`. Summarise problems in plain words and give each one's fix. If all checks pass, say so in one line. |
| `/devmon rename <name>` / `/devmon rename <devmon> <name>` | Run `rename` with the same words. Relay errors exactly (eggs can't be renamed). |
| `/devmon uninstall` | Follow **Uninstall** below. |
| `/devmon reset` | Run `reset --plan` and show it. It's permanent (all devmons and history go), so only after a clear yes run `reset --apply` and show the new egg. |
| `/devmon spaces` | Run `spaces` and show its list verbatim. |
| `/devmon new` | Run `spaces --json`. If nothing is `available`, relay the reasons. Otherwise ask the user to pick one of the available spaces, then run `new here` (repo/folder) or `new <label>` (tool/app). |
| `/devmon new <space>` | Run `new` with the same words. On refusal, relay the reason exactly; never try a workaround. Relay the "Colours:" line too. |
| `/devmon switch <devmon>` | Run `switch` with the same words (a name, `Egg N`, or the space's name, like `my-app`). Show the card it prints. |
| `/devmon ide` | Run `ide` and relay each editor setup and its state (installed, loaded, needs a reload, open but not installed). |
| `/devmon ide install` | Run `ide install --plan` and show it. It lists every place the extension should go, including editor windows launched with their own folders (detected while they're open). If it lists more than one, ask which (use the `[id]` shown) and run `ide install --apply --targets <id,id>`; otherwise run `ide install --apply`. Only after a clear yes. Remind the user to reload each window. Re-running it updates the extension. If the user says an editor uses its own folders and it isn't listed (it's closed), add `--editors cursor --user-data-dir <dir> --extensions-dir <dir>` to both the plan and apply. |
| `/devmon ide uninstall` | Same flow with `ide uninstall --plan`, then `ide uninstall --apply [--targets <ids>]`. |
| `/devmon help` / `/devmon list` | Run `list` and show its output verbatim in a text block. |
| `/devmon roster` | Run `roster` and show it verbatim. |
| `/devmon show [devmon]` | Run `show` (with the devmon's name if given) and show the card. |
| `/devmon stats [devmon]` / `/devmon log [devmon]` | Run `stats` or `log` and show it verbatim. If asked why a stat is high or low, explain from the breakdown it prints. |
| `/devmon form [devmon] <stage>` | Run `form` with the same words and show the card it prints. Relay refusals exactly (they list the unlocked stages). |
| `/devmon history [devmon]` | Run `history` and show it verbatim. |
| `/devmon moves [devmon]` | Run `moves` and show it verbatim. |
| `/devmon learn [devmon] <1\|2>` / `/devmon skip [devmon]` | Replacing or skipping is permanent: if the user hasn't named the slot, show `moves` first and ask which move to replace. Then run `learn` or `skip` and relay the line it prints. |
| `/devmon stash <devmon>` / `/devmon swap <devmon>` | Run it and relay the line it prints (including refusals: eggs and the starter can't be stashed; swaps wait while the space has an egg). |
| `/devmon discard <egg>` | Run `discard <egg> --plan` and show it. It's permanent, so only after a clear yes run `discard <egg> --apply` and relay the line. |
| `/devmon pause` / `/devmon resume` | Run it and relay the line it prints. |
| `/devmon obsidian` | Run `obsidian` and show the vault list verbatim. |
| `/devmon obsidian install` / `uninstall` | Run it with `--plan`, show the list, and only after a clear yes run it with `--apply`. Remind the user to restart Obsidian after installing. |
| `/devmon new folder <path>` | For a folder that isn't the current directory (or a vault devmon didn't find). Run `new folder <path>` with the user's path and relay the result. |
| `/devmon apps [filter]` | Run `apps` (with the filter if given) and show it verbatim. Any listed app can get an egg with `/devmon new <app name>` (macOS only). |
| `/devmon eggs` | Run `eggs` and show its list verbatim. |
| `/devmon statusline` | Run `statusline` and relay whether it's on, plus the preview. |
| `/devmon statusline on` / `off` | Run `statusline on --plan` (or `off --plan`), show the list, ask, and only after a clear yes run the same with `--apply`. Mention a Claude Code restart if it doesn't appear. |

Run `spaces` and `new` from the session's current directory (never `cd` first): only the repo or folder the
session is in can become a space.

Anything else (`battle`, ...) isn't built yet: say it's coming in a later phase and point to `/devmon list`.

## Hatching

At 30 active minutes an egg starts **hatching**: the background agent asks Claude Code (`claude -p`, on the user's
plan) to design its creature from the egg's context, validates the pixel art, and saves the creature and its name.
This happens on its own; `/devmon`, `eggs` and the editor show "hatching…" meanwhile. If a design fails it retries
(5, 15, then 60 minutes); `doctor` shows why. Never design or draw a creature yourself in the conversation.

Evolution works the same way: at Lv.25, 50, 75 and 100 the background agent evolves the creature into a bigger form
(cards show "evolving…" meanwhile), keeps every earlier form, and updates its traits.

Fallback only: if a command prints `NEEDS NAME: Egg N · <space kind> · <space> · <type>` lines (a devmon that
hatched without a name), name each of them before replying:

1. Invent a short, original name (1-20 characters: letters, numbers, spaces, hyphens, apostrophes) that fits the
   space and type. Make it unique among the user's devmons and never based on an existing franchise character.
2. Run `rename "Egg N" <Name>`.
3. Tell the user it hatched, show the name, and say they can change it with `/devmon rename <devmon> <name>`.
   Don't paste the `NEEDS NAME` lines themselves. (Users with the editor extension can also name it there.)

## Setup

1. Ask how to get the GitHub username, with two options: **Automatic (GitHub CLI)** or **Type it myself**.
   - Automatic: run `setup --detect-username`. On success, confirm the detected name with the user.
     If it exits with code 3, say detection didn't work and ask them to type it.
   - Type it: take the username they give (strip a profile URL down to the name).
2. Run `setup --plan`. Show the numbered list exactly as printed and ask whether to apply it.
3. Only after a clear yes: `setup --apply --username <name> --source auto|manual`.
4. Show the results and the egg card. If a line starts with `!`, explain it and its fix plainly.

Setup is safe to re-run: it keeps existing devmons and replaces only its own hooks.

## Uninstall

1. Run `uninstall --plan` and show the list. Ask whether to apply.
2. On a clear yes, run `uninstall --apply`. Devmons and history are kept.
3. Only if the user explicitly asks to delete everything: run `uninstall --plan --purge`, show it, and point
   out that it permanently deletes all devmons, history and the saved GitHub token. Ask again and run
   `uninstall --apply --purge` only after a second clear yes.

## Rules

- Never read, print or ask for the contents of any `.env` file. The scripts load the token themselves.
- Don't edit files in `~/.devmon` by hand; use the CLI.
- Keep creature names and art original; never base them on an existing franchise character or mascot.
- `scripts/snapshot.mjs` is the GitHub-snapshot prototype, kept for battles later. Don't use it for these commands.

Design decisions and the full roadmap are in `references/design.md`. Read it only when changing behaviour.
