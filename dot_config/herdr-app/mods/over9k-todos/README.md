# Over9k To-do

The To-do panel from Over9k, adapted to Herdr without global setup. Lists are
Markdown files under `${XDG_DATA_HOME:-~/.local/share}/over9k/todos`; no project
file, agent instruction, hook, shell profile or `~/.local/bin` wrapper is made.
There is no `TODO.md` sync in this release and `.git/info/exclude` is untouched.

## Project identity

The identity is the canonical Git common directory. Worktrees of one repository
share a list. The filename is the readable repository name plus a full SHA-256
of that identity, and every file stores the same identity in its first line. A
mutation rechecks it under a lock; a malformed file or a different identity is
refused instead of overwritten.

## Local CLI

The CLI is the only write path used by the panel. Its installed absolute path is
shown by the panel's agent prompt; for this checkout it is:

```sh
~/.config/herdr-app/mods/over9k-todos/todo.mjs --help
```

Examples:

```sh
todo.mjs list
todo.mjs add "fix the parser" --due "2026-12-10 15:00"
todo.mjs done 1
todo.mjs edit 1 "fix the parser and add a test"
todo.mjs rm 1
todo.mjs list --all --json
```

The CLI resolves the project from its current folder by default. `--project
DIR` targets another local checkout and `--identity ID` uses the canonical
identity printed by `--json` when the caller has no project folder.

Mutations take one exclusive lock, read the latest file, and replace it with an
atomic rename. Concurrent writers therefore serialize; if the lock cannot be
taken the command exits with code 75 and changes nothing. `--expect HASH` makes
the panel act only on the snapshot it drew.

A process killed while holding the lock leaves `<file>.lock` behind. The next
write fails with that path instead of guessing that the lock is stale; remove it
only after checking that no To-do process is still running.

## Agent compatibility

Storage is provider-independent. Any agent that can execute the installed CLI
can use the same list. The panel only offers a running local agent, or a program
explicitly selected from Herdr's `knownAgents()`, and sends through generic
`hc send` / `space.new` APIs. It does not read provider session files or install
provider hooks.

The absolute path is host-local. A container, sandbox, remote space, or different
machine may not be able to execute it. In that case the agent must leave the item
open; the panel does not claim a task completed until the stored Markdown item is
actually ticked. Remote spaces and ambiguous agent targets are not guessed.
