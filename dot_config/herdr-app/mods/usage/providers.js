// The two providers this setup reads: MiniMax and Command Code.
//
// A provider answers with the same small result, and nothing more:
//
//   { provider, status, reason, updatedAt, limits }
//
// status is "ok" when there is something to show, "unavailable" when the
// source answers but has no usable value in it, and "error" when the source
// could not be read at all. The three are told apart, so that a wrong key, a
// network that is down and a quota that is not there do not look the same.
// limits are named windows: { label, usedPercent, resetAt }. There is no
// credit field: no source here says what a credit is.
//
// Where this comes from: docs/provider-contracts.md.

// The MiniMax token plan endpoint, as the M Plan FAQ documents it.
export const MINIMAX_ENDPOINT = "https://www.minimax.io/v1/token_plan/remains";

// How long a request may take, the headers and the body together, before it
// is given up on.
export const TIMEOUT_MS = 10000;

// A request that is still running. The app has no way to cancel a fetch, so
// the next poll waits for this one instead of starting a second one beside
// it: one request at a time, whatever the first one does.
const running = new Map();

// Forgets a request that is still running. Only the tests need this: a
// request that hangs would otherwise be waited for by every later test.
export function reset() {
  running.clear();
}

// The two windows of a MiniMax plan, and the fields of the response they are in.
const WINDOWS = [
  { label: "5h", percent: "current_interval_remaining_percent", reset: "end_time" },
  { label: "7d", percent: "current_weekly_remaining_percent", reset: "weekly_end_time" },
];

// A result with nothing in it.
function empty(provider, status, reason, now) {
  return { provider, status, reason, updatedAt: now, limits: [] };
}

// A provider that could not be read, and why.
export function failure(provider, reason, now = Date.now()) {
  return empty(provider, "error", reason, now);
}

// The results of a refresh and the ones before it: a provider that could not
// be read keeps the numbers it had, marked as stale.
export function merge(before, fresh) {
  const old = new Map(before.map((r) => [r.provider, r]));
  return fresh.map((r) => {
    if (r.status === "ok") return r;
    const keep = old.get(r.provider);
    if (!keep || keep.status !== "ok") return r;
    return { ...keep, status: r.status, reason: r.reason, stale: true };
  });
}

// The MiniMax plan quota, from one answer of the documented endpoint.
// The endpoint answers 200 even when the key is wrong, so the status code in
// the body is what says whether the answer is a quota at all.
export function minimax(body, now = Date.now()) {
  if (!body || typeof body !== "object") return empty("minimax", "error", "Malformed response", now);
  const resp = body.base_resp;
  if (!resp || typeof resp !== "object" || typeof resp.status_code !== "number") {
    return empty("minimax", "error", "Malformed response", now);
  }
  if (resp.status_code === 1004) return empty("minimax", "error", "Authentication error", now);
  if (resp.status_code !== 0) return empty("minimax", "unavailable", "Quota unavailable", now);
  const rows = body.model_remains;
  if (!Array.isArray(rows)) return empty("minimax", "error", "Malformed response", now);
  // Only the general bucket is plan quota. The video bucket reports 100% while
  // the plan rejects the request, so it is not a quota to show.
  const general = rows.find((row) => row?.model_name === "general");
  if (!general) return empty("minimax", "unavailable", "Quota unavailable", now);
  const limits = [];
  for (const window of WINDOWS) {
    const percent = general[window.percent];
    const reset = general[window.reset];
    // A missing or out-of-range percentage is no value, and a reset time in the
    // past means the answer is stale: both windows are left out.
    if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    if (typeof reset !== "number" || !Number.isFinite(reset) || reset <= now) continue;
    limits.push({ label: window.label, usedPercent: 100 - percent, resetAt: reset });
  }
  if (!limits.length) return empty("minimax", "unavailable", "Quota unavailable", now);
  return { provider: "minimax", status: "ok", reason: null, updatedAt: now, limits };
}

// One request to the endpoint, with the plan key. The key goes into the
// Authorization header and nowhere else: not into the URL, not into a
// message, not into anything that is written down. The body is read here, so
// that a server that sends its headers and then hangs is given up on as well.
async function read(key, fetchImpl) {
  const res = await fetchImpl(MINIMAX_ENDPOINT, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
  const status = res.status ?? (res.ok ? 200 : 500);
  if (status === 401 || status === 403) return { kind: "auth" };
  if (status === 429) return { kind: "rate" };
  if (!res.ok) return { kind: "provider" };
  let body;
  try {
    body = await res.json();
  } catch {
    return { kind: "malformed" };
  }
  return { kind: "body", body };
}

// The MiniMax plan quota, read from the endpoint with the plan key.
//
// `after` is the clock of the caller: the app passes its own timer, the tests
// pass a fake one. The app has no timer of its own - `setTimeout` is not there
// - so there is no default to fall back on.
export async function fetchMinimax(key, now = Date.now(), options = {}) {
  const { fetchImpl = fetch, after, timeoutMs = TIMEOUT_MS } = options;
  if (!key) return failure("minimax", "No MiniMax key in the environment", now);
  if (typeof after !== "function") throw new Error("fetchMinimax needs a clock: after(ms, cb)");
  // A request that is still running is waited for, not repeated.
  let entry = running.get("minimax");
  if (!entry) {
    const request = read(key, fetchImpl);
    entry = { request, receivedAt: null };
    running.set("minimax", entry);
    const done = () => {
      entry.receivedAt = Date.now();
      if (running.get("minimax") === entry) running.delete("minimax");
    };
    request.then(done, done);
  }
  let timer = null;
  const giveUp = new Promise((_, reject) => {
    timer = after(timeoutMs, () => reject({ timedOut: true }));
  });
  let answer;
  try {
    answer = await Promise.race([entry.request, giveUp]);
  } catch (e) {
    return failure("minimax", e?.timedOut ? "Timed out" : "Network unavailable", entry.receivedAt ?? Date.now());
  } finally {
    timer?.cancel?.();
  }
  // The windows are as fresh as the answer is: a window that reset while the
  // answer was on its way is already over.
  const receivedAt = entry.receivedAt ?? Date.now();
  if (answer.kind === "auth") return failure("minimax", "Authentication error", receivedAt);
  if (answer.kind === "rate") return failure("minimax", "Rate limited", receivedAt);
  if (answer.kind === "provider") return failure("minimax", "Provider error", receivedAt);
  if (answer.kind === "malformed") return failure("minimax", "Malformed response", receivedAt);
  return minimax(answer.body, receivedAt);
}

// Command Code's plan limits are not available: the CLI has no documented
// machine-readable account-level source, and the token usage of a request is
// not a quota. The row says so instead of showing a bar.
export function commandCode(now = Date.now()) {
  return empty("commandcode", "unavailable", "Unavailable", now);
}
