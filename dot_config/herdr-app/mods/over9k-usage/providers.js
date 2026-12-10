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
// limits are named windows: { label, usedPercent, resetAt }. A monthly grant
// is shown as a percentage, not as a second kind of value.
//
// Where this comes from: docs/provider-contracts.md.

// The MiniMax token plan endpoint, as the M Plan FAQ documents it.
export const MINIMAX_ENDPOINT = "https://www.minimax.io/v1/token_plan/remains";

// Command Code's billing routes, as the cmd CLI uses them and CodexBar reads
// them. They are alpha routes: no compatibility promise, but the only source
// of the rolling caps and monthly credits this account exposes.
export const COMMANDCODE_CREDITS_ENDPOINT = "https://api.commandcode.ai/alpha/billing/credits";
export const COMMANDCODE_SUBSCRIPTIONS_ENDPOINT = "https://api.commandcode.ai/alpha/billing/subscriptions";

// The subscription only enriches the monthly grant. It must not hold the
// rolling windows behind the full request deadline.
export const COMMANDCODE_SUBSCRIPTION_TIMEOUT_MS = 2000;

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

// The grants CodexBar maps to Command Code plans, pinned at commit
// fb5adb1a53ef4e30bb6e76405c470d92de2103ac in
// Sources/CodexBarCore/Providers/CommandCode/CommandCodePlanCatalog.swift.
// The credits answer omits `monthlyCreditsGranted` on this account, so the
// subscription's plan id is the only way to turn the remaining dollars into a
// percentage. An unknown plan gets the rolling windows and no monthly percent.
const COMMANDCODE_GRANTS = {
  "individual-go": 10,
  "individual-go-v1": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-max": 150,
  "individual-ultra": 300,
};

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
    // Only a failed request keeps the last numbers. An authoritative
    // unavailable answer means the source has no quota to confirm anymore.
    if (r.status !== "error") return r;
    const keep = old.get(r.provider);
    // The numbers of the last answer that worked are kept, and they are kept
    // as well when the refresh after that fails as well.
    if (!keep || !keep.limits.length) return r;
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
async function read(url, key, fetchImpl) {
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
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

// One URL, read once. The name keeps the requests of one provider together:
// a request that is still running is waited for, not repeated.
async function ask(name, url, key, fetchImpl, after, timeoutMs) {
  let entry = running.get(name);
  if (!entry) {
    const request = read(url, key, fetchImpl);
    entry = { request, receivedAt: null };
    running.set(name, entry);
    const done = () => {
      entry.receivedAt = Date.now();
      if (running.get(name) === entry) running.delete(name);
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
    return { kind: "failure", reason: e?.timedOut ? "Timed out" : "Network unavailable", receivedAt: entry.receivedAt ?? Date.now() };
  } finally {
    timer?.cancel?.();
  }
  return { ...answer, receivedAt: entry.receivedAt ?? Date.now() };
}

function failureReason(answer) {
  if (answer.kind === "auth") return "Authentication error";
  if (answer.kind === "rate") return "Rate limited";
  if (answer.kind === "provider") return "Provider error";
  if (answer.kind === "malformed") return "Malformed response";
  return answer.reason ?? "Network unavailable";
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
  const answer = await ask("minimax", MINIMAX_ENDPOINT, key, fetchImpl, after, timeoutMs);
  // The windows are as fresh as the answer is: a window that reset while the
  // answer was on its way is already over.
  if (answer.kind !== "body") return failure("minimax", failureReason(answer), answer.receivedAt);
  return minimax(answer.body, answer.receivedAt);
}

// A number from JSON, including the numeric strings the billing routes use.
function number(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// An epoch in milliseconds, or an ISO date, as milliseconds. The billing
// routes use both seconds and milliseconds.
function timestamp(value) {
  const n = number(value);
  if (n != null && n > 0) return n > 10_000_000_000 ? n : n * 1000;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// One rolling window, or null when the answer does not have a usable cap.
function commandCodeWindow(value, label, now) {
  if (!value || typeof value !== "object") return null;
  const cap = number(value.cap);
  const used = number(value.used);
  const resetAt = timestamp(value.resetAt);
  if (cap == null || cap <= 0 || used == null || used < 0 || resetAt == null) return null;
  // A window that ended before the answer arrived is over, not a zero left.
  if (resetAt <= now) return null;
  return { label, usedPercent: Math.max(0, Math.min(100, (used / cap) * 100)), resetAt };
}

// The plan and billing period from `/alpha/billing/subscriptions`. A failed or
// malformed lookup is not an error of the credits answer; it only means the
// monthly grant has to come from the credits response or cannot be sized.
export function commandCodeSubscription(body) {
  if (!body || typeof body !== "object" || body.success !== true || body.data == null) return null;
  const data = body.data;
  if (typeof data !== "object" || typeof data.planId !== "string" || !data.planId) return null;
  return {
    planId: data.planId,
    status: typeof data.status === "string" ? data.status : null,
    currentPeriodEnd: timestamp(data.currentPeriodEnd),
  };
}

// Command Code's rolling 5h and 7d caps, plus the monthly grant when its size
// is known. `monthlyCredits` is what is left; the grant is in the response when
// Command Code reports it, or in CodexBar's plan table when it does not.
export function commandCode(body, subscription = null, now = Date.now()) {
  if (!body || typeof body !== "object" || !body.credits || typeof body.credits !== "object") {
    return empty("commandcode", "error", "Malformed response", now);
  }
  const limits = [];
  const windows = body.windowLimits ?? body.credits.windowLimits;
  for (const [label, name] of [["5h", "fiveHour"], ["7d", "weekly"]]) {
    const limit = commandCodeWindow(windows?.[name], label, now);
    if (limit) limits.push(limit);
  }
  const remaining = number(body.credits.monthlyCredits);
  const granted = number(body.credits.monthlyCreditsGranted) ?? (subscription ? COMMANDCODE_GRANTS[subscription.planId] : null);
  if (remaining != null && granted != null && granted > 0) {
    limits.push({
      label: "30d",
      usedPercent: Math.max(0, Math.min(100, ((granted - remaining) / granted) * 100)),
      resetAt: subscription?.currentPeriodEnd ?? null,
    });
  }
  if (!limits.length) return empty("commandcode", "unavailable", "Quota unavailable", now);
  return { provider: "commandcode", status: "ok", reason: null, updatedAt: now, limits };
}

// The Command Code plan usage, read with the API key the app has in its
// environment. The credits answer is the source of every number; the optional
// subscription answer only sizes the monthly grant and says when it resets.
export async function fetchCommandCode(key, now = Date.now(), options = {}) {
  const { fetchImpl = fetch, after, timeoutMs = TIMEOUT_MS } = options;
  if (!key) return failure("commandcode", "No Command Code key in the environment", now);
  if (typeof after !== "function") throw new Error("fetchCommandCode needs a clock: after(ms, cb)");
  const [credits, subscriptions] = await Promise.all([
    ask("commandcode-credits", COMMANDCODE_CREDITS_ENDPOINT, key, fetchImpl, after, timeoutMs),
    ask("commandcode-subscriptions", COMMANDCODE_SUBSCRIPTIONS_ENDPOINT, key, fetchImpl, after,
      Math.min(timeoutMs, COMMANDCODE_SUBSCRIPTION_TIMEOUT_MS)),
  ]);
  if (credits.kind !== "body") return failure("commandcode", failureReason(credits), credits.receivedAt);
  const subscription = subscriptions.kind === "body" ? commandCodeSubscription(subscriptions.body) : null;
  return commandCode(credits.body, subscription, credits.receivedAt);
}
