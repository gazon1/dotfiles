# Shared Git state between git-panel-gpt and git-diff

`git-panel-gpt` is the sole owner of Git polling and Git reads. `git-diff` consumes what the
panel publishes instead of asking Git itself. The contract below is the only channel between
them; a consumer that cannot prove freshness discards the result.

## Published key

`git-panel-gpt.state` (shared state). The panel calls `setShared` on every lifecycle
transition: loading, successful read, error, or unavailable; `git-diff` reads it with `shared`.

## Notification

The published value alone is not enough: a consumer that reads it still has to know that it
must read again. So the panel tells the diff pane when it has published, with the app's own
mod command:

    run("git-diff.refresh")

The command reaches the mod (`nextCommand()`), and the pane answers it by reading the files of
the working tree again (`lists()`). A read that is running when the word comes is not started a
second time: the one that runs after it does, once (`relist`).

A pane that is not on screen reads nothing, and the publication is not spent: when the pane is
shown again it compares the publication it has with the one that is published, and reads the
files again when they differ.

There is one owner of the reads: `git-panel-gpt`. It watches the folder, it polls, and it
publishes. `git-diff` has no timer and no watch of its own; the file list of a working tree is
what the panel published, and the diff of the file that is shown is read on demand.

## Shape

```
{
  on,                 // execution target (machine) the read ran on, or null for local
  root,               // checkout root the read ran in
  identity,           // { root, dir, common, dirId, commonId, on } from git-guard.probe, or null
  branch,             // current branch name, or null when detached
  head,               // HEAD sha the read was taken at
  epoch,              // unique id for the publication lifecycle of a target; changes when target/root/identity changes
  generation,         // monotonically increasing number within an epoch; new value on every publish
  publishedAt,        // epoch ms when this value was written
  status,             // parsed status object (git.parseStatus) or null while loading
  refs,               // parsed refs (git.parseRefs) or null
  stashes,            // parsed stashes (git.parseStashes) or null
  numstat,            // parsed numstat (git.parseNumstat) or null
  loading,            // true while a poll is in flight
  error,              // message string when the last poll failed, else null
  available           // false when no repository is selected / reachable
}
```

## Lifecycle

The panel publishes a loading state for a target as soon as its identity is known and a read has
begun. A successful read replaces it with an available state. A failed read replaces it with a
state that has `error` set. When no repository is available, the panel publishes an unavailable
state. Consumers must reject loading, error and unavailable states; they are lifecycle
transitions, not data.

The panel also publishes when the context changes: the folder or the machine it reads. The
checkout of the context before is not the checkout of this one, so the panel says so at once,
without waiting for a probe that may never succeed. The transition is an unavailable state with
a new epoch and no identity, and the same goes for a context with no folder and for a read that
failed before there was an identity to publish. The snapshot of the checkout before is never
left published as if it still were about the current context.

## Freshness rules

- `epoch` is global and monotonic. If the incoming epoch differs from the current one, it is
  accepted only when `incoming.epoch > current.epoch`. Identity is checked only after the
  epoch comparison.
- Within the same epoch, the identity must match. A different identity in the same epoch is
  stale and rejected.
- Within the same epoch and identity, accept only publications whose `generation` is greater
  than the last accepted one. Older generations are stale.
- Equal generation is accepted only when `publishedAt` is newer.
- Loading, error and unavailable states are lifecycle transitions, not data. A consumer must
  reject them and must not keep the previous snapshot as current: a loading publication about
  the same checkout leaves what is on the screen, marked as not current (`updating…`); an
  error, an unavailable state, or a publication about another checkout leaves the pane empty,
  so that no file of another repository is shown.
- A new epoch starts its generations at 1 again, whatever the generation of the epoch before it
  was. The generation counts inside one epoch, never across epochs.

## Invalidation

- Target change (machine or root): the panel increments `epoch` and restarts `generation` at 1,
  republishing with the new identity; consumers accept because epoch/identity changed.
- Mutation: the panel re-polls immediately and republishes with an incremented generation;
  consumers that already rendered the pre-mutation data see the new generation and re-render.
- A failed remote operation never falls back to local execution: `on` stays the selected
  target and `error` is set.

## Polling ownership

- Only `git-panel-gpt` calls `cx.timer.every` for Git (periodic polling of repository state).
  `git-diff` registers no Git timer and does not poll. It consumes `git-panel-gpt.state` for
  lists, status and invalidation.
- Only `git-panel-gpt` watches the folder for changes: it reads the repository again and
  publishes. `git-diff` watches nothing: a change under the folder reaches the pane through
  the publication of the panel.
- `git-diff` still performs demand-driven Git reads for the selected diff and for operations
  that require file contents (diff, blob context, branch comparison, hunk staging). These are
  not polling and are not replaced by shared state.
- All mutations still execute through their respective guard. Shared state carries no diff
  contents.
