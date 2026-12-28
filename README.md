# devmon

Pixel creatures that live in your editor's sidebar and level up as you work. For Cursor and VS Code, on macOS, Windows and Linux.

![Two example devmons, each growing through five forms](examples/forms.png)

There are two ways to get one:

- **Hatch your own.** You get an egg, it hatches after 30 active minutes, and Claude designs its creature from how you worked. This needs [Claude Code](https://code.claude.com) and the `/devmon` skill, which the installer can add.
- **Add one from a file.** If someone gave you a devmon file (`Name.devmon.json`), or you [made one](examples/README.md), add that. It doesn't need Claude Code.

## Install

Download [devmon.zip](../../releases/latest/download/devmon.zip). If you have a devmon file, leave it in your Downloads folder and the installer adds it too.

**With Claude Code (easiest).** Paste this into Claude Code:

```
Unzip devmon.zip from my Downloads folder and follow the INSTALL.md inside it.
```

**In a terminal.** You need [Node.js](https://nodejs.org) 18 or newer. Add `--skill` to the end if you want to hatch your own.

macOS or Linux:

```bash
cd ~/Downloads && unzip -o devmon.zip && node devmon/install.mjs
```

Windows (PowerShell):

```powershell
cd ~\Downloads; Expand-Archive -Force devmon.zip .; node devmon\install.mjs
```

**With neither.** Unzip it, run **Extensions: Install from VSIX...** in your editor's command palette and pick `devmon.vsix`.

Then run **Developer: Reload Window** from the command palette in every open window, and click the egg icon in the sidebar. If you added the skill, start a new Claude Code session and run `/devmon setup` for your first egg.

## Using it

- Your first devmon is your starter, whether it hatched or came from a file. It earns XP for each active minute, for active days in a row, and for working in more than one project. As it levels up, it evolves.
- Active means typing, saving, committing, or anything else changing files in the projects you have open, like Claude Code. Build output and files git ignores don't count. With the `/devmon` skill, more counts: Claude Code sessions, any repo, and the apps and notes you've made devmons for.
- To add a devmon from a file later, run **devmon: Add a devmon from a file** in the command palette, or use the panel's **...** menu.
- Drag your devmons to reorder them. The button at the top right of the panel switches between the detailed and compact views.
- **devmon: Pause or resume** in the command palette stops all counting.
- With the skill, `/devmon help` in Claude Code lists every command.

## What it records

Counts of active minutes and projects per day, kept in `~/.devmon` on your computer. It never records your code or what you type, and it has no server.

The skill does more, because its eggs belong to a project or app. It adds a small background process and global git hooks, keeps a local log that includes file paths, and uses your own Claude Code to design creatures. Read [what setup changes](skill/README.md#what-setup-changes) first; `/devmon setup` also shows you every change and asks before making any.

## Updates

devmon asks GitHub for a new version once a day and shows an **Update** button when there is one. To check right away, run **devmon: Check for updates**. Your devmons and their progress are kept.

## Removing it

Run `node devmon/install.mjs --uninstall`, or `/devmon uninstall` in Claude Code if you have the skill. Without the skill, you can remove a single devmon by deleting its `.creature` file from `~/.devmon/gifts`.

## Contributing

Ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
