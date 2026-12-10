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
| `dot_config/herdr-app/mods/over9k-usage/` | this repository: the Usage block of the sidebar (adapted from Over9k) |
| `dot_config/herdr-app/mods/over9k-prompts/` | this repository: the Timeline panel of the panel stack |
| `dot_config/herdr-app/mods/over9k-todos/` | this repository: the To-do panel of the panel stack (adapted from Over9k) |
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

`mods/over9k-usage` is the Usage block of the sidebar: the plan limits of the providers this setup
uses. The presentation is Over9k's ([herunan/herdr-over9k](https://github.com/herunan/herdr-over9k),
MIT, and its `LICENSE` is kept next to the mod): one row per provider with its limits, when its
fullest limit resets and how much of it is used; a click opens every limit as a bar; the block's
height follows what is shown, and a sidebar folded to its rail shows a cell per provider.

The mod keeps the id of the upstream mod (`over9k-usage`), so the layout names it the way the
upstream layout does. The block of the layout has the id `usage`, and the mod finds itself by
that pair.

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
  * `search` - the Project Search, which returns to `files`;
  * `timeline` - the Timeline (`over9k-prompts`): the turns of a Command Code session;
  * `todo` - the To-do (`over9k-todos`): the task lists of the repositories.

The stack starts on `files`.
* `search-keys` - a zero-height `project-search` helper that is always there. It is what shows the
  search when the panel is hidden, so the search is one key away without the panel being open;
* `link_handlers: ["editor-links"]` - so that a path in the terminal opens in our editor.

Go to File is a popup (`mod.open:go-to-file`) and needs no block in the layout. The file editor
is a pane of its own, opened by the file tools - it is not a child of the panel stack.

The tab bar shows a button for every panel of that stack that is opened by it, and the button
opens it: `layout.select {stack: "panel-body", child: <id>}` and `layout.show {id: "panel"}` are
what the button does, and the same two commands are what any other way of opening a panel has to
do. Search is not one of them: it keeps its own shortcut and its own helper, and the tab bar does
not take that away from it. There is no second switcher for the Timeline or the To-do.

### The Timeline panel

`mods/over9k-prompts` is the Timeline of the panel stack: the turns of a session, the question and
the answer, with the model that answered and the numbers of that answer. The name and the place
are Over9k's; what it reads is not. Over9k reads Claude Code sessions, this setup reads the
sessions of Command Code, and only those: `~/.commandcode/projects/<project>/<session>.jsonl`.
The MiniMax sessions are not read - their format on disk is not a documented contract
([provider-contracts.md](provider-contracts.md)).

Which session is shown is the person's choice. Herdr knows no session id of a provider, so the
session of the focused agent cannot be found by looking for it: the sessions are listed, newest
first, and the one that is wanted is opened. The session of the project that is focused is marked.
When the focus moves to another project, what is open is closed, so that the conversation of one
agent is not shown in the place of another's. A session whose project is not known is closed as
well: it is not shown in the place of a project it may not belong to.

That is a rule of the opening too, and not only of the focus: a session whose project is not known
is not opened while a project is focused, and the panel says why it is not shown. A session whose
project is known is opened, even when it is the session of another project: the person chose it
out of the list, and the list says which project it is of. A session whose project is not known
is opened when no project is focused, for then there is no other project to show it in the place
of. The focus is looked at again before the session is shown: a focus that moved while the header
of the session was read closes the session, as it closes it at any other time.

The project of the session that is open is kept with the session, and not in the list of the
sessions: the list holds the newest ones only, and the session that is open can be older than all
of them. The session that is open is read all the same: the newest sessions are what the panel
shows, and not what is read. The project of a session that the list does not show is read from
the header of its file, so that a session that is older than all of them is closed with the focus
as well, and not kept open in the place of another project.

The focus is looked at again after the sessions are scanned and after a transcript is read: the
focus can move while the files are read, and the conversation of one agent is not shown in the
place of another's, not even for the time that one scan takes.

A scan that failed is not an empty list: the panel says what went wrong, and not that there is no
session. A directory of the projects that cannot be walked - it may not be read, or one of the
directories in it may not be read - is not an empty list of sessions either: the walk fails, and
the list that was there is kept. A directory that is not there is not a failure: there are no
sessions before the first one is written, and that is an empty list.

The files of the checkpoints and of the prompts are beside the sessions, and are not sessions:
they are left out when the files are found. A file that is left is a session because its own
first record says so, and not because it is in the projects directory: a file that says nothing
about a session is not shown in the list. A symbolic link is not a session file either, and it is
not followed: a session is a file of the projects directory, and not whatever it points at.
The walk does not go into a hidden directory: it is not a directory of the sessions, and the
time of the walk is not spent there.

The tree of the sessions is walked once, and the headers of the files are read until the sessions
that are wanted are found: a file of the projects directory that is not a session does not count
as one, and it does not stop the walk. The newest files are read first. The bound of the files
that are looked at is said when it is reached: the list is not whole, and the panel says so
instead of showing a whole list that is not one. The file of the session that is open is read as
well: the session that is open can be older than all the sessions that are listed, and it is read
all the same.

The tree is not listed again from the beginning at every poll. The helper keeps what it found in
the directories of the projects, and a directory that has not changed is not listed again: only
the directories that changed are, and the whole tree is looked at again from time to time. A tree
with few directories is walked whole every time: the walk of it is cheap, and the times of the
files of it are fresh.
The cache is an economy and not a condition: a cache that cannot be written or read is not said,
and the scan is whole without it. What the walk cost is said with the answer of the scan: how many
directories were visited, how many of them were listed again, and how many files of them looked
like a session.

The times of the files are read again at every scan, and not taken from the cache: a file that was
written to did not change the directory around it, and the list of the newest sessions is made of
the times of the files. A session that was written to is the newest one, even when the directory
around it did not change at all.

The walk of the tree is bounded: at most a few hundred directories are visited in one scan, and a
tree that is bigger than that is walked in pieces. The walk goes on at the poll that follows, from
the place where it stopped, and the place is kept. While the walk is not done, the list of the
sessions is not whole - a directory that was not visited yet may hold a session that is newer than
the ones that are shown - and the panel says so instead of showing a whole list that is not one.
The walk of the tree begins again when it is done.

A file of the projects whose header could not be read is not a file that is not a session: what it
is, is not known, and the list of the sessions is not whole because of it. The panel says how many
files could not be read, and it does not show the list as a whole one.

A header that could not be read is not a header that says the file is not a session: what the file
is, is not known, and the file is not shown as a session until it is known. The scan of the
sessions is one operation: when it fails, the panel says what went wrong and keeps the list it
had - a scan that failed is not an empty list.

What went wrong with the header of a session is said, and it is not turned into a session whose
project is not known: a file that is not there, a file that may not be read, a file that was
replaced by another one and a header that is not text are four different things, and the panel
says which one it is.

The list says the name of the project and the whole path of it: two projects may have the same
name, and the path tells them apart.

A row of the list that is out of date is not opened in the place of the session that was chosen:
the file at that place may hold another session now, and the id of the session and its project say
that it is another conversation. The panel says that the row is out of date, looks at the list
again, and opens nothing.

What a turn says of itself is what the transcript says: the model, and the input tokens, the
output tokens and the cost of the request that wrote the answer. There is no live counter - a turn
that is still running has no answer and no numbers, and the panel says that instead of guessing
them. Only the new bytes of a transcript are read and parsed.

The identity of a conversation and the identity of its file are two things. The device and the
inode say which file is read, and the id of the session and its project say which conversation
it is. A file that was replaced is checked before anything of it is shown: the header of the file
that is there now is read, and a file that holds another session is not shown in the place of the
session that was open. The conversation that was open is not kept when the file holds another
one: the panel says that the file holds another session now, and it shows nothing in its place.

A read of a transcript is bounded: at most four megabytes are read at once, and the rest of a
file that grew a lot is read by the polls that follow. The work of one poll is bounded too.

The bound of a read and the bound of a record are two things. A record that is bigger than the
bound of a read is read as one line, with the bound of a record - sixteen megabytes - and a record
that is bigger than that is not read: the panel says what the bound is, and it does not read the
same bytes again and again. A record that is not whole yet is read again when it is whole, as any
other record is.

A transcript is a file of lines, and a line is a record. A line that is not whole yet is not read
at all: it is read again from its beginning when it is whole, and half a line is not a record. A
read that starts in the middle of a line leaves that line out - it is half a line - and a read that
starts at the beginning of a line keeps it, so that the record that was written after the last
read is not lost.

The bytes of a file are read by `session.py`, a small helper that knows the filesystem and nothing
of the format of a session: it opens the file, checks the device and the inode of the file that is
open against the ones that were found, and reads the bytes of a range with `os.pread`. It says in
one line of JSON what it read: the text of the whole lines of the range, the place where the last
of them ends, and the state of the lines - `whole` when the range ends with a whole line, `tail`
when the last line of it is not whole yet, and `none` when the range holds no whole line at all. It
says also whether the range starts in the middle of a line. One line of JSON, and not fields that
are separated by a tab: a path with a tab or a newline in its name is not another path.

A range that holds no whole line is read again from the same place, and not from the end of it:
the line that is not whole is read again when it is whole, and half a line is not a record. That is
what keeps a record that was written in parts from being parsed out of its middle.

The place of the next read is counted in bytes, and the bytes are counted by the helper that reads
the file: the text that was decoded does not say how many bytes it was, because a read that starts
in the middle of a character decodes that character wrong. A file that is read from its end starts
in the middle of a line, and in the middle of a character too.

The place of the next read is counted from the bytes that were read, and not from the file as it
is at another moment: a file that is written to while it is read does not make the read skip what
was written in between, and the bytes after the last whole line are read again when they are
whole.

A file that was replaced is read again, and the size of a file says nothing about that: the
device and the inode of the file say which file it is. A file that is another file is read again
from the end of its own window, and what was read of the old one is gone.

The identity of a file is checked in the same operation that reads its bytes, and not only when
the sessions are scanned: the file is opened once, and the device and the inode of the file that
is open are compared with the ones that were found. A file that was replaced in between is not
read at all - the bytes of another file are never taken for the bytes of this one - and the
session is read again from the beginning, of the file that is there now.

The header of a file is read of the file that is open as well: the identity of the file and the
header of it are of one file, and not of two files that were there one after the other. The
helper opens the file once, takes the identity and the size of it from that file, and reads the
header out of it.

The identity of a file is kept until the file is read again: a read that does not happen - the
file is empty, or it cannot be read - does not make the next read forget that the file is another
one. A file that was replaced by an empty one says so at once, and not when it is full again.

The records of a transcript are a tree: every record says which record it answers. The panel
shows the branch that is alive: the path from the last record to the root of the tree. The other
branches are not shown: their answers were not given to this conversation, and a history that
never was is not shown as one. An answer belongs to the question it answers, and not to the
question that came before it in the file. An answer whose question was not read - the file is read
from its end - has no question to answer, and it is a turn of its own: it is not put under a
question that is not its own. A record that says nothing at all about its parent continues the
record before it, because there is nothing else to say about it.

The result of a tool call is not a turn: it is the answer of the tool, and it belongs to the turn
whose model called the tool. The text of a tool call and the text of its result are not the text
of the answer. A record that says which model it is, one that says which effort it is, and a
compaction of the context are said, and they do not break the chain of the records.

A session that is not there any more is not shown as it is: the turns of a file that is gone are
cleared, and the panel says that the session is not there. A file that could not be read is not
the same thing: the turns that were read are kept, and the panel says that what is on the screen
is from the last read.

The session that is open is one thing, and not a set of fields that may disagree with each other:
the file of it, the identity of the conversation and the identity of the file, the project it
was started in, the transcript that was read of it, the turns that are on the screen, and its
state. The state is one of seven things: it is being read, it is read, it is read in part, what is
on the screen is from the last read, the session is not there any more, the file holds another
session now, or what went wrong is said.

The first read of a transcript starts at its end, so that a long file is not read whole. The window
is doubled only when the window cut a record of the file: a range that holds no whole line and
starts in the middle of one is a record that is bigger than the window, and the file is read again
with a wider one - a session whose last answer is huge is shown, and not an empty panel. The
number of turns says nothing about the size of the window: a session of service records alone, or
of records of a kind that is not known, has no turn at all, and it is not read whole for it.

The work of one poll is bounded too: a file that grew a lot is read in pieces, and the rest of it
is read by the polls that follow. What is on the screen is then a part of the transcript, and the
panel says so: a transcript that is read in part is not shown as one that is read whole, and it is
read whole before it is said to be. The budget of the poll is four reads of the file: the first
read of a poll is a read too, and not a read after the first one. A session whose last record is
bigger than the window of it is read with a wider window - the window is doubled every time, and
it does not grow beyond the bound of a record - and the reads of it are not among the four.

A window that is not presented is not looked at: the files are not scanned until it comes back.

The panel looks for the sessions every five seconds. The cost of it does not grow with the whole
history of Command Code: the scan reads the headers of the files until the sessions that are
wanted are found, and it stops there, and the directories of the projects that have not changed
are not listed again. The walk of the tree visits every directory of it, and the number of the
directories that were visited is said with the answer of the scan, so that the cost of the poll
is measured and not guessed at.

The history of a session does not grow for ever either: the reader keeps a bound of the records
of a transcript, and it cuts the history at the beginning of a turn, so that the turn that is
shown first keeps its question, and the chain of the records of it is whole.

One read runs at a time. The poll of the panel and the opening of a session by hand both ask for
the file, and a queue keeps them apart: two reads of one file at the same time would read the
same bytes twice, and the turns of one session would end up in the place of another's.
The queue is the only thing that serializes the work. What was read by an operation that is not
wanted any more - another session was opened while the file was read - is thrown away by the
number of that opening. The choice of a session does not wait for the reading of the one that
was open before it.

The mod has three parts. `reader.js` reads the file: the bytes of it, the place of the next read,
and the identity of the file. `session.py` is the helper that touches the filesystem: it opens the
file, checks its identity, and reads the bytes of it. `commandcode.js` knows the format of Command
Code: the records, the tree of them, and the turns. The file knows nothing of the format, and the
format knows nothing of the file: a MiniMax transcript will need a module of its own, and the
reader of the file will not be rewritten for it.

The panel asks the format of a session of one adapter only: the records of the lines that were
read, the turns of the records, and what the session says of itself. Command Code is the only
provider there is for now, and there is no framework of providers: the adapter of the next one
will be a module of its own, and the reader of the files will not be rewritten for it.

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
| `python3` | herdr-pkg, the HTML preview of the editor, and the Timeline: the transcripts of Command Code are read by a helper of its own (`session.py`) |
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
       herdr-app check ~/.config/herdr-app/mods/over9k-usage
       herdr-app check ~/.config/herdr-app/mods/over9k-prompts
       herdr-app check ~/.config/herdr-app/mods/over9k-todos

3. **The window** - the smoke test no suite replaces: switch the layout, focus the terminal and
   the editor, search in a local and in a remote project, copy and move a file in the Explorer,
   replace and undo in the Search, open a file with Go to File, save a file in the editor and see
   it arrive on the other machine. `herdr-app status` says what the window shows, and
   `herdr-app do app.restart` restarts it after the dotfiles have been applied.

The order is always the same: apply, run the suite, run the check, then look at the window.
