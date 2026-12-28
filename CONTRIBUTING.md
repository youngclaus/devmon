# Contributing

Build anything you like on a branch, or on a fork if you can't push here. Nothing reaches anyone's editor until it's merged into `main` and released.

1. Branch off `main`: `git switch -c your-name/what-it-does`.
2. Make the change and try it (below).
3. Run `node --test` and `node build.mjs`. The same checks run on your pull request.
4. Open a pull request into `main`, with a screenshot if it changes how something looks.

There's nothing to install: no dependencies, just Node 22 or newer.

## Trying your change

In VS Code or Cursor, open this repo and press **F5**. A second window opens running your version. It keeps its data in `.devmon-dev/` here, so your real devmons aren't affected, and it starts with an example one.

Every pull request also builds `devmon.zip`. It's at the bottom of its **Checks** run, under Artifacts, so anyone can install a branch before it's merged.

## Where things are

| Folder | What's in it |
|---|---|
| `skill/extension/` | The editor extension. `extension.js` is the main file; `media/panel.js` and `panel.css` draw the sidebar |
| `skill/extension/media/gifts.js` | Devmons added from a file: checking them, what they count, and their levels |
| `skill/extension/media/update.js` | The update check |
| `skill/scripts/` | The `/devmon` commands, the background agent, and hatching |
| `skill/scripts/lib/style.mjs` | The art rules every new creature has to follow |
| `examples/` | Two devmon files to try or copy, and how to make one |
| `install/` | The installer and its instructions |

## Please keep

- **It stays private.** Count things; never record code, messages or anything typed, and never send anything anywhere.
- **It never loses progress.** Changes to what's saved in `~/.devmon` have to read what's already there.
- **No one's own devmon goes in the repo.** They're files people keep and share themselves. The two in `examples/` are only samples.
- **No dependencies.** It's easier to trust and there's nothing to keep patched.

## Releasing (repo owner)

Go to **Releases → Draft a new release**, type a new tag like `v0.10.0`, choose `main`, press **Generate release notes** and publish. A few minutes later the files are attached, and everyone is offered the update within a day. The tag is the version; nothing in the code needs changing.

Use the next minor version (`0.10.0`) for features and the next patch (`0.9.1`) for fixes. To undo a bad release, publish a newer one: going back to an older number does nothing for people who already updated.
