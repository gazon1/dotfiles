# Herdr in this repository

How the Herdr app is installed from these dotfiles, which of its parts this repository owns,
and how a change to them is checked. The tests themselves are in [testing.md](testing.md).

The setup is for Linux. Nothing here is written for another system, and the mods keep no
code for one.

## Source of truth and deployment

`dot_config/herdr-app` is the source tree; `~/.config/herdr-app` is where it is deployed. Chezmoi
copies the tree into the home and nothing else:

    chezmoi apply

`chezmoi apply` is offline. It does not download, update or rewrite any upstream package, and
the app does not fetch anything at startup. A change to the upstream packages is a deliberate
step of its own (see below), never a side effect of applying the dotfiles.

What is in the tree:

| Path | Who owns it |
| --- | --- |
| `dot_config/herdr-app/layouts/` | this repository: the layouts, `my-layout.json` among them |
| `dot_config/herdr-app/keys.json`, `settings.json`, `themes/` | this repository |
| `dot_config/herdr-app/remote-save.sh` | this repository: the one remote-save protocol |
| `dot_config/herdr-app/mods/file-editor/` | this repository: our own file editor |
| `dot_config/herdr-app/mods/git-panel-gpt/` | this repository: the Git panel |
| `dot_config/herdr-app/mods/my-agents/` | this repository: the Agents sidebar list |
| `dot_config/herdr-app/mods/usage/` | this repository: the Usage block of the sidebar |
| `dot_config/herdr-app/mods/github-tabs/` | this repository: the tab bar of the GitHub/ChatGPT review |
| `dot_config/herdr-app/mods/editor-links/` | this repository: opens a path in that editor |
| `dot_config/herdr-app/mods/pkg/` | this repository: herdr-pkg, the package manager |
| `dot_config/herdr-app/mods/file-explorer/`, `project-search/`, `go-to-file/` | upstream packages, with local changes (below) |
| `dot_config/herdr-app/mods/github/`, `git-diff/` | upstream mods, tracked here so that a fresh home gets them. `my-layout` uses none of them |

The rest of the mods the app ships (`files`, `changes`, `agents`, `sheet-*`, `pane`, `tabs`, `prompt`, ...) are not tracked at all: the app puts them in the home itself, and a fresh home gets them from the app, not from chezmoi.

What is *not* in the tree, because the app owns it and rewrites it: `frame/`, `icons/`, `view.json`,
`shared.json`, `installed.json`, `window.json`, `windows.json`, `seen.json`, `telemetry/`,
`update-notes*`, the `*.d.ts` type stubs and `AGENTS.md`. `.chezmoiignore` keeps them out of the
deployment, along with the whole of `data/`, which is runtime state.

One file under `data/` is tracked in Git anyway: `dot_config/herdr-app/data/pkg/packages.json`.
It is the *source* metadata of herdr-pkg: which upstream commit each package is at, and which of
its files were changed here. It is kept in Git so that the pins travel with the dotfiles, and it
is never deployed: `.chezmoiignore` excludes `.config/herdr-app/data/`, so the running copy of it
is the app's own runtime state, not the file from this repository.

## The upstream packages

Three packages are taken from [herdr-powertools](https://github.com/stefanoginella/herdr-powertools):

* `file-explorer` - the file panel of the layout;
* `project-search` - the search panel and the always-present helper that reveals it;
* `go-to-file` - the popup that finds a file by name.

They are installed and updated only through `dot_config/herdr-app/mods/pkg/pkg.py` (herdr-pkg),
with `HERDR_APP_HOME` pointing at the source tree, so that what is managed is the tree and not the
live home:

    HERDR_APP_HOME="$PWD/dot_config/herdr-app" python3 dot_config/herdr-app/mods/pkg/pkg.py list
    HERDR_APP_HOME="$PWD/dot_config/herdr-app" python3 dot_config/herdr-app/mods/pkg/pkg.py outdated
    HERDR_APP_HOME="$PWD/dot_config/herdr-app" python3 dot_config/herdr-app/mods/pkg/pkg.py update file-explorer --dry-run
    HERDR_APP_HOME="$PWD/dot_config/herdr-app" python3 dot_config/herdr-app/mods/pkg/pkg.py update file-explorer

The same thing is in the app itself: the `Packages` mod (`alt-shift-p`) runs the same script
against `~/.config/herdr-app`.

The workflow is the same every time:

1. `list` says what is installed, from where, and at which commit; `outdated` says what has a
   newer upstream commit.
2. `update --dry-run` shows the diff first. Read it, and read the `RECIPE.md` and the risk summary
   of the package before it is installed: these mods are trusted code that runs with the user's
   permissions.
3. `update` fetches the upstream commit, writes the new files into a staging folder, checks the
   result with `herdr-app check`, and only then puts it in place. A package that does not pass the
   check leaves the files that were there before - the old version is never lost to a bad update.
4. The local changes are merged in three ways: ours, theirs and the common base. A conflict is
   written out and left to be resolved by hand; the update does not pretend it succeeded.
5. The commit each package is at is written to `packages.json`, with the list of files changed
   here. That file is the record of what is upstream and what is ours.

The upstream `file-editor` is **not** installed: the editor in `mods/file-editor` is ours, and it
implements the shared-state API the three tools above use. The upstream Git Panel and Git Diff are
not part of this integration either - `mods/git-panel-gpt` is the Git UI, and it is the one the
layout shows.

The license of the upstream code is kept: `mods/file-explorer/`, `mods/project-search/` and
`mods/go-to-file/` carry the Apache-2.0 `LICENSE` and the `NOTICE` of herdr-powertools, and the
icons of the Explorer carry the license of the Material Icon Theme (`mods/file-explorer/icons/LICENSE`).
A package-scoped install does not copy the license of the repository root into the package, so
these files are tracked here and must not be dropped.

## The Git panel

`mods/git-panel-gpt` is the Git UI of this setup: the repository of the focused pane, its
history, its branches, remotes, tags, stashes and worktrees, what is not committed yet, the pull
requests of the repository with their checks and their runs, and the review of a pull request by
ChatGPT in the browser that is already open. Every write of the panel goes through
`mods/git-panel-gpt/ops.js`, which checks the checkout, the branch and the refs the action was
based on before it runs anything. The staging of a hunk in our own `mods/git-diff` is the other
write, and it uses its own copy of the same check. The diff of a file is shown by `mods/git-diff`.

The Git backend stays in the JavaScript of the mods. Moving it to a standalone program was
evaluated and refused; the measurement is in [git-backend.md](git-backend.md).

`herdr-app check` loads the panel, but it does not reach every line of it: the pull request of a
branch with conflicts is drawn by a line of code that nothing else runs. That line is drawn by a
test of its own (`mods/git-panel-gpt/render.test.mjs`), against elements that are a stand-in for
the app's own, so that a name used where a method belongs - `.flex_none` instead of
`.flex_none()` - is caught there as it is in the app: the name after it is not a function.

The upstream Git Client ([dougcunha/herdr-mods](https://github.com/dougcunha/herdr-mods/tree/main/git-client-app),
`mods/git-client`, read at commit `28fcdc9dd08bc4ff67ea22bbf55924c3af9da87c`) was evaluated as a
replacement and **not adopted** (issue #16). It is good code, and it loads on this app:
`herdr-app check` passes on 0.1.20. It was not adopted because it is about 2.3 times the size of
our panel (467 KB against 205 KB of JS and JSON), and because it has none of what this setup shows
around the repository - the pull requests, the checks and the runs, and the ChatGPT review. Its AI
and its conflict-agent paths are Claude Code and Codex. Adopting it would have meant extracting
the GitHub and ChatGPT workflow into a mod of its own first (#17) and keeping two Git clients in
step for the result, so the default of the decision - do not migrate - held.

`mods/git-panel` was a second copy of the panel without the ChatGPT part: everything it can do,
`mods/git-panel-gpt` can do too. It was removed (#16), and `layouts/main-edited.json` - the app's
main layout with the Git panel in it - uses `git-panel-gpt` as well, so there is one Git client
in this tree and one in the layout.

Nothing of the app's own went with it. The app brings its own `changes` panel - what is not
committed yet - and its own `main` layout still uses it; the panel that was removed here was the
one this repository had taken over, and the only thing that used it was `main-edited.json`.

## The Usage block

`mods/usage` is the Usage block of the sidebar: the plan limits of the providers this setup
uses. The presentation is Over9k's ([herunan/herdr-over9k](https://github.com/herunan/herdr-over9k),
MIT, and its `LICENSE` is kept next to the mod): one row per provider with its limits, when its
fullest limit resets and how much of it is used; a click opens every limit as a bar; the block's
height follows what is shown, and a sidebar folded to its rail shows a cell per provider.

How the numbers are kept current is this repository's own. The endpoint is asked once a minute,
never twice at the same time, and never while the window is not shown; a block that was made while
the window was hidden asks for its numbers as soon as it is shown. The polling is one task of the
view (`cx.spawn`), so it ends with the block and holds no context of its own. A request that has
already begun is not stopped when the window hides - the app cannot cancel it - only the next poll
waits for the window to come back. A request is given up on after ten seconds, headers and body
together: that is the deadline of the wait, not a cancellation - the app has no `AbortController`,
and its own transport gives a request up after thirty seconds - so the next poll waits for the
running request instead of starting a second one beside it. A refresh that fails keeps the numbers
that were there and marks them stale instead of emptying the block, and says why it failed; a
number that is older than fifteen minutes is stale as well. The three states of a provider - a
quota, an answer without a quota, and a failure to get an answer - are shown as three things. The
key is read with a five second limit, and a shell that could not run is told from a shell that found
no key. The block measures its own width in both of its forms, so that the sidebar folded to its
rail is the state of the window and not a number read out of the layout file, and the block leaves
the rail again when the sidebar is unfolded. A window whose reset time has passed is left out of
the row instead of being shown as a minute that is left, and the row says that the quota has reset.

What is read is not Over9k's. Claude, Codex and Gemini are not read at all - this setup has no
account with them, and their readers would only be dead code. MiniMax is read from its
documented token plan endpoint, with the plan key the app has in its environment
(`MINIMAX_API_KEY`): the key is read at runtime, is never written in this repository, and never
becomes an argument of a command. Command Code is read from the same alpha billing routes its
CLI and CodexBar use, with `COMMANDCODE_API_KEY`: the 5-hour and weekly windows come from
`/alpha/billing/credits`, and the monthly grant is sized by that answer or the subscription's
plan. These routes have no compatibility promise, so a changed shape is reported instead of
guessed around. What each value is and where it comes from is in
[provider-contracts.md](provider-contracts.md).

### The window smoke test

`herdr-app check` proves that the mod loads and renders once; it does not exercise the layout or
state transitions. Do this short check in the real window after a change to Usage:

1. Start Herdr: `Loading…` is shown, then the provider rows replace it.
2. Remove or break one provider key: that provider shows why it could not read the key, and the
   other provider still loads.
3. With data already shown, make a refresh fail (for example, disconnect the network): the old
   numbers stay, marked stale, with the reason beside them.
4. Click a provider row: its limits open as bars; click it again and they close.
5. Fold the sidebar to its rail and unfold it: the block becomes one cell per provider and returns
   to rows without restarting Herdr.
6. Drag the sidebar width: the row switches between rows and rail at the narrow width, and its
   height follows the content.
7. Wait for or inject a reset time that has passed: that window disappears instead of showing
   `0m`, and a provider with no live window says `Quota reset`.
8. After a successful Command Code answer, force an authoritative `unavailable` answer: its old
   limits disappear; a later request error must not bring them back.

## The layout

`dot_config/herdr-app/layouts/my-layout.json` is the layout in use. What is in it:

* the sidebar: spaces, the **Agents** list (`my-agents`, ours: it says the pull request of
  every agent), the **Usage** block (`usage`, ours: the plan limits of MiniMax and Command
  Code) and the footer;
* the tab bar (`github-tabs`), which is where the pull requests of the GitHub/ChatGPT review get
  a tab each;
* the panel stack `panel-body`, whose child IDs are kept as they were:
  * `files` - the File Explorer;
  * `changes` - the Changes panel of the app: what is not committed yet;
  * `git` - the Git panel (`git-panel-gpt`): the repository itself, its state, its commits and its
    pull requests;
  * `search` - the Project Search, which returns to `files`.

The stack starts on `files`.
* `search-keys` - a zero-height `project-search` helper that is always there. It is what shows the
  search when the panel is hidden, so the search is one key away without the panel being open;
* `link_handlers: ["editor-links"]` - so that a path in the terminal opens in our editor.

Go to File is a popup (`mod.open:go-to-file`) and needs no block in the layout. The file editor
is a pane of its own, opened by the file tools - it is not a child of the panel stack.

### Keys

Upstream's default keys are not copied verbatim: `ctrl-shift-e` splits a pane here, `ctrl-shift-f`
searches the terminal, and a global `ctrl-z` would take the job control of the terminal away.
The keys that were added are:

| Key | Action |
| --- | --- |
| `ctrl-alt-o` | Go to File (`mod.open:go-to-file`) |
| `ctrl-alt-f` | Project Search: show the panel and search (`project-search.toggle`) |
| `f4` / `shift-f4` | next / previous search result |
| `ctrl-alt-z` | File Explorer: undo the last operation (`file-explorer.undo`) |

They are checked against the keymap the running app made of `keys.json`
(`docs/tests/fixtures/herdr-keys.json`), so a binding the app would not take is caught without a
keyboard. The keys themselves are still to be pressed by hand: this machine runs Wayland, where a
key cannot be sent from the outside.

## Platform and dependencies

The app this repository is written for is Herdr app 0.1.20: the mods are pinned to it. The API
it offers is the one of that version: `AGENTS.md` and `herdr.d.ts` in `~/.config/herdr-app` are
shipped by the app and describe the mod API it supports. They are not copied into this repository,
so that the types never go stale against the app. A machine may run a newer app - the measurement
in [git-backend.md](git-backend.md) was made on 0.1.21 - and then it is that newer pair of files
that describes the API it offers.

External programs that are needed:

| Program | Why |
| --- | --- |
| `rg` (ripgrep) | Project Search and Go to File. It must be on the machine **of the project**, not only here: a search of a remote project runs `rg` there |
| `flock` (util-linux) | the lock of the remote save. Part of every Linux; a machine without it cannot save a file this way, and says so |
| `git` | the Git panel and the GitHub review |
| `gh` | the GitHub mod: pull requests, issues, worktrees |
| `python3` | herdr-pkg, and the HTML preview of the editor |
| `setsid`, GNU coreutils (`mv -T -n`, `cp --attributes-only`, `readlink -n`, `stat`) | the search process group and the file operations |

The Git panel needs `git`, a shell (`sh`) and the utilities it calls on the machine **of the
project**: `stat`, `cut` and `sed` (the guard), `find` (the repositories under a folder), `head`
(that same `find` pipeline, GNU coreutils) and `env` (the network operations, `fetch`, `pull` and
`push`, which run `env GIT_TERMINAL_PROMPT=0 git ...`). The Git diff adds `awk` (the context of a
gap: `git cat-file blob ... | LC_ALL=C awk ...`). That is the whole of it: the Git backend runs
in the JavaScript of the mods, in the app itself. A
standalone helper in Python or Node was evaluated and refused: it would need its runtime on every
remote machine, and nothing in this setup can put one there. What was measured is in
[git-backend.md](git-backend.md).

The Explorer does its file operations itself, in shell (`mods/file-explorer/scripts/*.sh`): copy,
move and make, with a staging folder of its own and a rollback that puts the file back where it
was. There is no macOS Finder integration in it: no Finder clipboard, no drag and drop of files
from the Finder, no Finder "Add Files", no Trash. The only file manager it knows is the panel
itself.

Herdr mods are trusted executable code that runs with the user's permissions. Read the source and
the risk summary of a package before it is installed.

## Validation

Three different things, none of which replaces the others:

1. **The Node suite** - `npm test`, the pure tests in `docs/tests`. No network, no window, no
   home directory. It covers the shell of the file operations, the remote save, the search, the
   keys and the layout.
2. **The static check** - `herdr-app check <mod>` loads a mod in Herdr's own engine and says what
   is wrong with it. It needs Herdr, so it stays on this machine:

       herdr-app check ~/.config/herdr-app/mods/file-explorer
       herdr-app check ~/.config/herdr-app/mods/project-search
       herdr-app check ~/.config/herdr-app/mods/go-to-file
       herdr-app check ~/.config/herdr-app/mods/file-editor
       herdr-app check ~/.config/herdr-app/mods/usage

3. **The window** - the smoke test no suite replaces: switch the layout, focus the terminal and
   the editor, search in a local and in a remote project, copy and move a file in the Explorer,
   replace and undo in the Search, open a file with Go to File, save a file in the editor and see
   it arrive on the other machine. `herdr-app status` says what the window shows, and
   `herdr-app do app.restart` restarts it after the dotfiles have been applied.

The order is always the same: apply, run the suite, run the check, then look at the window.
