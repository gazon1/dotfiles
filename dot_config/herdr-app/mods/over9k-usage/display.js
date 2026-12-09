// What the Usage block shows of a provider: the headline limit, the texts of a
// row, and whether the numbers are current.
//
// This part is pure - it takes what the providers say and gives back what is
// written - so that it can be tested without the app. The view draws what this
// says; it decides nothing of its own.

// The name of a provider, as it is shown.
const NAMES = { minimax: "MiniMax", commandcode: "Command Code" };

// How old the numbers may be and still be shown as current. This is a policy
// of the view: the provider says nothing about how long its answer stays true.
export const FRESH_MS = 900000;

// The height of the things the block draws, in logical pixels.
export const ROW = 28, LIMIT = 20, CELL = 34;

// Seconds as "12m", "3h 54m", "6d 23h". A time that is gone says "0m": it
// is not dressed up as a minute that is left.
export function left(s) {
  s = Math.round(s);
  if (s <= 0) return "0m";
  return s < 3600 ? `${Math.max(1, Math.floor(s / 60))}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

// The row of one provider: its name, its limits and whether the numbers are
// current.
export function row(result, now = Date.now()) {
  // A window that ended before this moment is over: it is not shown as if it
  // were still running, and it is not dressed up as a minute that is left.
  const live = result.limits.filter((l) => l.resetAt == null || l.resetAt > now);
  return {
    key: result.provider,
    name: NAMES[result.provider] ?? result.provider,
    status: result.status,
    reason: result.reason,
    stale: result.stale === true || (result.updatedAt != null && now - result.updatedAt > FRESH_MS),
    // The windows of a quota that has ended are over: there is nothing to
    // show until the next answer.
    ended: result.status === "ok" && result.limits.length > 0 && live.length === 0,
    limits: live.map((l) => ({
      label: l.label,
      used: l.usedPercent,
      resetAt: l.resetAt,
      left: l.resetAt ? (l.resetAt - now) / 1000 : null,
    })),
  };
}

// What the block says when it has no numbers of its own to show: it is still
// asking, it failed, or it has nothing at all. When there are numbers, the
// message is the reason of a failure that happened beside them.
export function state(results, { loading = false, error = null } = {}) {
  if (results.length) return { kind: "data", message: error };
  if (loading) return { kind: "loading", message: "Loading…" };
  if (error) return { kind: "error", message: error };
  return { kind: "empty", message: "No data yet" };
}

// The height of the block: every row, plus the limits of the rows that are
// open, plus the note under them. A sidebar folded to its rail shows one cell
// per provider instead, and the note is a cell as well.
export function height(results, open = new Set(), rail = false, state = null) {
  const kind = state?.kind ?? "data";
  const note = state?.message ?? null;
  // Without rows the note is all there is.
  if (kind !== "data") return rail ? 8 + CELL : 6 + ROW;
  if (rail) return 8 + results.length * CELL + (note ? CELL : 0);
  return 6 + results.reduce((n, r) => n + ROW + (open.has(r.provider) ? r.limits.length * LIMIT + 4 : 0), 0) + (note ? ROW : 0);
}

// The limit a provider's row shows: the one picked for it, or else its fullest.
export function headline(row, picked = {}) {
  if (!row.limits?.length) return null;
  return row.limits.find((l) => l.label === picked[row.key]) ?? row.limits.reduce((a, b) => (b.used > a.used ? b : a));
}

// What a provider says when it has no numbers to show.
export function reason(row) {
  // A quota whose windows are all over is not unavailable: it is a quota that
  // has reset, and the next answer says what it is again.
  if (row.ended) return "Quota reset";
  return row.reason ?? "Unavailable";
}
