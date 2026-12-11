// Pure rules for accepting/rejecting a published Git state. No Herdr, no Git, no I/O.
// A consumer keeps the last accepted publication and compares a new one against it.

// Identity of a checkout: root, per-worktree git dir, common git dir, their filesystem
// identities, and the execution target.
export function sameIdentity(a, b) {
  if (!a || !b) return false;
  return a.root === b.root && a.dir === b.dir && a.common === b.common
    && a.dirId === b.dirId && a.commonId === b.commonId && (a.on ?? null) === (b.on ?? null);
}

// Whether an incoming publication should be accepted given the last accepted one.
// Returns true for the initial (null current), for a new target/epoch, or for a newer
// generation within the same epoch and identity. Stale (older generation) is rejected.
export function acceptPublication(current, incoming) {
  if (!incoming) return false;
  if (current == null) return true;
  // Epoch is global: a newer epoch always wins, even if the identity differs.
  if (incoming.epoch !== current.epoch) return incoming.epoch > current.epoch;
  // Within one epoch, identity must match; a different target is stale.
  if (!sameIdentity(current.identity, incoming.identity)) return false;
  if (incoming.generation > current.generation) return true;
  if (incoming.generation < current.generation) return false;
  // Equal generation: accept only if published later (re-publish).
  return (incoming.publishedAt ?? 0) > (current.publishedAt ?? 0);
}

// Convenience: reject stale.
export function isStale(current, incoming) {
  return !acceptPublication(current, incoming);
}

// Increment helpers for the publisher.
export function nextEpoch(current) {
  return (current?.epoch ?? 0) + 1;
}
export function nextGeneration(current) {
  if (current == null) return 1;
  return (current.generation ?? 0) + 1;
}