# Shared Git state between git-panel-gpt and git-diff

`git-panel-gpt` is the sole owner of Git polling and Git reads. `git-diff` consumes what the
panel publishes instead of asking Git itself. The contract below is the only channel between
them; a consumer that cannot prove freshness discards the result.

## Published key

`git-panel-gpt.state` (shared state). The panel calls `setShared` with a new value on every
successful poll and after every mutation; `git-diff` reads it with `shared`.

## Shape

```
{
  on,                 // execution target (machine) the read ran on, or null for local
  root,               // checkout root the read ran in
  identity,           // { root, dir, common, dirId, commonId, on } from git-guard.probe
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

## Freshness rules

- A consumer accepts a published value only within the same `epoch` and `identity`. A different
  `epoch` or `identity` means a new target: accept regardless of generation.
- Within the same epoch and identity, a consumer accepts only publications whose `generation`
  is greater than the last accepted one. Older generations are stale.
- `generation` never decreases within an epoch. `epoch` changes (and generation restarts at 1)
  when the target, root or identity changes.
- Initial/unpopulated state is `null` (no publish yet): consumers treat it as loading and
  render nothing Git-derived.
- Loading: `loading === true` with the previous data retained; consumers keep showing the
  last accepted data but mark it stale if `publishedAt` is older than their own timeout.
- Error: `error` set, `available` may stay true; consumers show the error and keep the last
  accepted data.
- Unavailable: `available === false`; consumers render the empty state and must not fall
  back to a local Git read.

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
- `git-diff` still performs demand-driven Git reads for the selected diff and for operations
  that require file contents (diff, blob context, branch comparison, hunk staging). These are
  not polling and are not replaced by shared state.
- All mutations still execute through their respective guard. Shared state carries no diff
  contents.