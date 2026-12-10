// Pure rules for accepting/rejecting a published Git state. No Herdr, no Git, no I/O.
// Mirror of git-panel-gpt/shared-state.js (kept per-mod because a mod's files are its own).

export function sameIdentity(a, b) {
  if (!a || !b) return false;
  return a.root === b.root && a.dir === b.dir && a.common === b.common
    && a.dirId === b.dirId && a.commonId === b.commonId && (a.on ?? null) === (b.on ?? null);
}

export function acceptPublication(current, incoming) {
  if (!incoming) return false;
  if (current == null) return true;
  if (!sameIdentity(current.identity, incoming.identity)) return true;
  if (incoming.epoch !== current.epoch) return incoming.epoch > current.epoch;
  if (incoming.generation > current.generation) return true;
  if (incoming.generation < current.generation) return false;
  return (incoming.publishedAt ?? 0) > (current.publishedAt ?? 0);
}

export function isStale(current, incoming) {
  return !acceptPublication(current, incoming);
}

export function nextEpoch(current) {
  return (current?.epoch ?? 0) + 1;
}
export function nextGeneration(current) {
  if (current == null) return 1;
  return (current.generation ?? 0) + 1;
}