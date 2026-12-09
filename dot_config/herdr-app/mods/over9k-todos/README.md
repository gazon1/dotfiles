# Over9k To-do

The To-do panel from Over9k, adapted to Herdr without global setup. Lists are
Markdown files under `${XDG_DATA_HOME:-~/.local/share}/over9k/todos`; no project
file, agent instruction, hook, shell profile or `~/.local/bin` wrapper is made.
There is no `TODO.md` sync in this release and `.git/info/exclude` is untouched.

The upstream UI is from `herunan/herdr-over9k` at commit
`2fde4a48f99b94b7ccbc8240c6504e96e4ed7997`. This package is the local adaptation;
there is no second installer or update mechanism.

## Project identity

The identity is the canonical Git common directory plus its filesystem
device/inode/birth time. Worktrees of one repository share a list, while deleting and
recreating a checkout at the same path produces a new identity. Non-Git folders
use the same filesystem identity for the directory itself. The filename is the
readable repository name plus a full SHA-256 of that identity, and every file
stores the same identity in its first line. A mutation rechecks it under a lock;
a malformed, stale or different identity is refused instead of overwritten.
Path-only identities from the earlier draft are treated as unsupported legacy
records rather than guessed into the current checkout.

Each task has a stable `id` in its Markdown metadata. Older v1 lists without ids
stay readable: the first mutation assigns deterministic legacy ids and writes
them back without changing task text, due dates or completion timestamps.

## Local CLI

The CLI is the only write path used by the panel. It is a separate interface for
people and for agents whose environments have been verified; for this checkout:

```sh
~/.config/herdr-app/mods/over9k-todos/todo.mjs --help
```

Examples:

```sh
todo.mjs list
todo.mjs add "fix the parser" --due "2026-12-10 15:00"
todo.mjs done <id>
todo.mjs done-many <id> <id>
todo.mjs edit <id> "fix the parser and add a test"
todo.mjs rm <id>
todo.mjs rm-many <id> <id>
todo.mjs list --all --json
```

The CLI resolves the project from its current folder by default. `--project
DIR` targets another local checkout and `--identity ID` uses the canonical
identity printed by `--json` when the caller has no project folder.
In the panel, `#project` can target every project already in the store by its
saved slug, even when that project has no open space.

Folder identities are checked at most once every five minutes. Removing or
replacing a repository is picked up on the next TTL check; a failed check drops
the cached identity instead of treating the old value as current.

Bulk done/undo/delete in the panel use one CLI mutation per project, so one
`--expect`, lock, read and atomic write cover all selected items of that list.

Mutations run under util-linux `flock`, read the latest file, and replace it
with an atomic rename. Concurrent writers wait for the lock; if it cannot be
taken within five seconds the command exits with code 75 and changes nothing.
The kernel releases the lock on process death, so a crashed writer does not
disable the store. `--expect HASH` makes the panel act only on the snapshot it
drew.

The internal mutation path checks `/proc/locks` for a kernel `FLOCK` matching
the current PID, device and inode of this list. An environment variable, a
hidden CLI flag, or an ordinary open file descriptor cannot bypass `flock`.

`<file>.lock` may remain after any write. That is only the lock's inode; it does
not mean the lock is held. Never delete a running process's lock to work around
contention.

The due-date language is intentionally small: `@today`, `@tomorrow`, a weekday
(`@mon` or `@monday`), `@nextweek`, `@eom`, `@HH:MM`, `@9am`, `@in2h`, `@in3d`,
and explicit `@YYYY-MM-DD` dates, optionally followed by a time. A weekday is
the whole word: `@monitor` and `@monkey` stay text of the task. Explicit dates
are validated before storage, and display uses `Intl.DateTimeFormat` rather
than changing the stored value.

After a day or weekday, a bare hour is also accepted: `0` is midnight, `1–7`
mean 13:00–19:00, `8–12` stay in the morning/noon, and `13–23` use 24-hour time.

## Agent compatibility

Storage is provider-independent. Any agent that can execute the installed CLI
can use the same list. The panel only offers a running local agent, or a program
explicitly selected from Herdr's `knownAgents()`, and sends through generic
`hc send` / `space.new` APIs. It does not read provider session files or install
provider hooks.

The absolute path is host-local. A container, sandbox, remote space, or different
machine may not be able to execute it. Since Herdr has no generic API that proves
an agent's execution environment can reach the host path, the panel deliberately
sends no completion command by default. The agent leaves the item open; the panel
does not claim a task completed until the stored Markdown item is actually ticked.
Remote spaces and ambiguous agent targets are not guessed.
