// What the block shows of a provider, without the app: the headline limit, the
// texts of a row and whether the numbers are current.
import assert from "node:assert/strict";
import test from "node:test";
import { FRESH_MS, headline, height, left, reason, row, state } from "./display.js";

const now = 1_800_000_000_000;
const limits = [
  { label: "5h", usedPercent: 17, resetAt: now + 3 * 3600 * 1000 },
  { label: "7d", usedPercent: 42, resetAt: now + 6 * 86400 * 1000 },
];
const ok = { provider: "minimax", status: "ok", reason: null, updatedAt: now, limits };

test("the row of a provider has its name and its limits", () => {
  const r = row(ok, now);
  assert.equal(r.key, "minimax");
  assert.equal(r.name, "MiniMax");
  assert.equal(r.stale, false);
  assert.deepEqual(r.limits.map(l => l.label), ["5h", "7d"]);
  assert.equal(r.limits[0].left, 3 * 3600);
});

test("the headline of a row is its fullest limit", () => {
  const r = row(ok, now);
  assert.equal(headline(r).label, "7d");
  assert.equal(headline(r).used, 42);
});

test("the limit that is picked is the headline", () => {
  const r = row(ok, now);
  assert.equal(headline(r, { minimax: "5h" }).label, "5h");
  assert.equal(headline(r, { minimax: "5h" }).used, 17);
});

test("a provider without limits has no headline", () => {
  const r = row({ provider: "commandcode", status: "unavailable", reason: "Unavailable", updatedAt: now, limits: [] }, now);
  assert.equal(headline(r), null);
  assert.equal(reason(r), "Unavailable");
});

test("the reason of a failure is what it says", () => {
  const r = row({ provider: "minimax", status: "error", reason: "Network unavailable", updatedAt: now, limits: [] }, now);
  assert.equal(reason(r), "Network unavailable");
  assert.equal(r.stale, false);
});

test("numbers that are too old are stale", () => {
  const old = { ...ok, updatedAt: now - FRESH_MS - 1000 };
  assert.equal(row(old, now).stale, true);
  assert.equal(row({ ...ok, updatedAt: now - FRESH_MS + 1000 }, now).stale, false);
});

test("numbers that a failed refresh kept are stale", () => {
  const kept = { ...ok, stale: true };
  assert.equal(row(kept, now).stale, true);
});

test("the time left is written as it is read", () => {
  assert.equal(left(30), "1m");
  assert.equal(left(3600 * 3 + 600), "3h 10m");
  assert.equal(left(86400 * 6 + 3600 * 2), "6d 2h");
  assert.equal(left(-10), "0m");
  assert.equal(left(0), "0m");
});

test("a window that ended is not shown as if it were running", () => {
  const over = { ...ok, limits: [{ label: "5h", usedPercent: 17, resetAt: now - 1000 }] };
  const r = row(over, now);
  assert.deepEqual(r.limits, [], "the window that is over is left out");
  assert.equal(r.ended, true);
  assert.equal(reason(r), "Quota reset");
});

test("a window that is still running is kept, and the row is not ended", () => {
  const r = row(ok, now);
  assert.equal(r.ended, false);
  assert.notEqual(reason(r), "Quota reset");
});

test("a failed refresh keeps its reason beside the old numbers", () => {
  const kept = { ...ok, status: "error", reason: "Timed out", stale: true };
  const r = row(kept, now);
  assert.equal(r.stale, true);
  assert.equal(r.reason, "Timed out");
  assert.deepEqual(r.limits.map(l => l.label), ["5h", "7d"], "the numbers of before are kept");
});

test("the block says that it is asking", () => {
  assert.deepEqual(state([], { loading: true }), { kind: "loading", message: "Loading…" });
});

test("the block says why it has nothing", () => {
  assert.deepEqual(state([], { error: "Could not read the environment" }), { kind: "error", message: "Could not read the environment" });
  assert.deepEqual(state([], {}), { kind: "empty", message: "No data yet" });
});

test("a failure beside the numbers is said under them", () => {
  const s = state([ok], { error: "Could not read the environment" });
  assert.equal(s.kind, "data");
  assert.equal(s.message, "Could not read the environment");
});

test("the height of the block follows what is shown", () => {
  const two = [ok, { provider: "commandcode", status: "unavailable", reason: "Unavailable", updatedAt: now, limits: [] }];
  assert.equal(height(two, new Set()), 6 + 28 * 2);
  assert.equal(height(two, new Set(["minimax"])), 6 + 28 * 2 + 20 * 2 + 4);
  assert.equal(height(two, new Set(), true), 8 + 34 * 2);
});

test("the height of a block without rows is the note", () => {
  assert.equal(height([], new Set(), false, { kind: "loading", message: "Loading…" }), 6 + 28);
  assert.equal(height([], new Set(), false, { kind: "error", message: "Could not read the environment" }), 6 + 28);
  assert.equal(height([], new Set(), false, { kind: "empty", message: "No data yet" }), 6 + 28);
  assert.equal(height([], new Set(), true, { kind: "loading", message: "Loading…" }), 8 + 34);
});

test("a note under the rows has a height of its own", () => {
  const two = [ok, { provider: "commandcode", status: "unavailable", reason: "Unavailable", updatedAt: now, limits: [] }];
  assert.equal(height(two, new Set(), false, { kind: "data", message: "Could not read the environment" }), 6 + 28 * 2 + 28);
  assert.equal(height(two, new Set(), true, { kind: "data", message: "Could not read the environment" }), 8 + 34 * 2 + 34);
  assert.equal(height(two, new Set(), false, { kind: "data", message: null }), 6 + 28 * 2);
});
