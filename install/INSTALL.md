# Installing devmon (instructions for Claude)

Someone asked you to install this folder. It adds **devmon** to Cursor and VS Code: pixel creatures in the sidebar that level up as they work. Cursor was renamed **Grok Build** in late 2026; they're the same editor, and the script calls both `Cursor`.

It's safe to run if they already have devmon: it updates it, and nothing they've raised is lost.

## What to do

1. Work from the folder that holds this file. It works on macOS, Windows, Linux and inside WSL.
2. Run `node install.mjs --dry-run`. It changes nothing. It lists the editors it found and any devmon files (`Name.devmon.json`) in Downloads or beside this folder, which it will add.
3. Tell them what it found. If there's more than one editor and they only want one, add `--only Cursor` or `--only "VS Code"` to the next command. If it says `FOUND THE SKILL`, tell them their `/devmon` skill gets updated too, with a backup in `~/.devmon/backups`.
4. If it didn't find the skill, ask whether they'd also like to hatch their own devmons. That adds the `/devmon` skill to Claude Code, which has a background process and global git hooks; those are only set up later, when they run `/devmon setup` and agree. If yes, add `--skill` to the next command. If no devmon file was found and they say no, tell them the panel will be empty until they add one.
5. Run `node install.mjs`. It prints one line per editor: `INSTALLED` or `FAILED`.
6. Tell them to run **Developer: Reload Window** from the command palette in each open editor window, then open the devmon (egg) icon in the sidebar. Don't quit or restart the editor for them; they may have unsaved work. If the skill was added, tell them to start a new Claude Code session and run `/devmon setup`.

If it says `NOT FOUND`, ask them to open their editor and run it again: portable copies and AppImages can only be found while they're open.

## If it says STOPPED

They've changed devmon's own files, and the script won't overwrite that. Nothing was changed. Offer to merge: the new versions are in `skill/` here, with the same paths as in their devmon skill folder. Merge each file it named, keeping their edits, copy the merged file over the one in `skill/`, and run `node install.mjs` again.

## By hand (no Node, or the script fails)

Not for someone who has the `/devmon` skill. Open the command palette (Cmd+Shift+P, or Ctrl+Shift+P on Windows and Linux), run **Extensions: Install from VSIX...** and pick `devmon.vsix`. Then run **devmon: Add a devmon from a file** if they have one. Or use the editor's own command with `--install-extension "<full path to devmon.vsix>" --force`:

| | Cursor | VS Code |
|---|---|---|
| macOS | `/Applications/Cursor.app/Contents/Resources/app/bin/cursor` (or the same path in `Grok Build.app`) | `/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code` |
| Windows | `%LOCALAPPDATA%\Programs\cursor\resources\app\bin\cursor.cmd` | `%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd` |
| Linux | `cursor` | `code` |

## What it does and doesn't do

- Counts active minutes and how many projects they're in while the editor is open, including when Claude Code changes files there. It never records code or what they type.
- Keeps everything in `~/.devmon`. Once a day it asks GitHub whether there's a newer devmon, and installs it only if they click Update.
- To pause it: **devmon: Pause or resume** in the command palette. To remove it: `node install.mjs --uninstall`, or `/devmon uninstall` if they have the skill.

Nothing here needs admin rights or a password. If a step seems to, stop and ask them.
