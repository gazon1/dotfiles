import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  COMMANDCODE_CREDITS_ENDPOINT,
  COMMANDCODE_SUBSCRIPTION_TIMEOUT_MS,
  COMMANDCODE_SUBSCRIPTIONS_ENDPOINT,
  MINIMAX_ENDPOINT,
  commandCode,
  commandCodeSubscription,
  fetchCommandCode,
  fetchMinimax,
  merge,
  minimax,
  reset,
} from "./providers.js";

const fixture = name => JSON.parse(readFileSync(new URL(`../../../../docs/tests/fixtures/providers/${name}`, import.meta.url), "utf8"));

// One moment for the whole file. The tests never read the wall clock: the
// answer of an endpoint is read when it arrives, and the windows of that
// answer are compared with the moment the answer arrived, so that moment has
// to be one the test chose. A test therefore says the same thing on every
// day of the year.
const NOW = 1796688000000;

// The captured answer's windows have ended by then, and the code reads a
// window that ended before the answer arrived as gone. A test that asks about
// a live plan therefore needs live windows: the windows of the answer are
// moved to the moment of the test, and the answer arrives at that moment too.
const livePlan = (now) => {
  const credits = fixture("commandcode-credits.json");
  for (const window of Object.values(credits.windowLimits ?? {})) {
    if (window && typeof window.resetAt === "number") window.resetAt = now + 60 * 60 * 1000;
  }
  return credits;
};

// The answer of the endpoint, as a stub of fetch hands it over.
const answer = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => {
    if (body === undefined) throw new SyntaxError("not json");
    return body;
  },
});

// With fetch stubbed for the time of one call.
async function withFetch(stub, run) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

// The clock of the tests: it gives the request up at once, instead of waiting
// ten seconds. The app has no timer of its own, so the clock is always given.
const soon = (ms, cb) => {
  const t = setTimeout(cb, 1);
  return { cancel: () => clearTimeout(t) };
};

// The clock of the tests, again: the answer arrives at NOW. Without this the
// answer would arrive at the wall clock of the machine, and the windows of
// the answer would be compared with a time the test did not choose.
const withClock = async (run) => {
  const real = Date.now;
  Date.now = () => NOW;
  try {
    return await run();
  } finally {
    Date.now = real;
  }
};

// The request, with the clock of the tests.
const quota = (key, now = NOW, options = {}) => withClock(() => fetchMinimax(key, now, { after: soon, ...options }));

const commandQuota = (key, now = NOW, options = {}) => withClock(() => fetchCommandCode(key, now, { after: soon, ...options }));

test("the MiniMax endpoint is the documented one", () => {
  assert.equal(MINIMAX_ENDPOINT, "https://www.minimax.io/v1/token_plan/remains");
});

test("the MiniMax answer becomes the two windows of the plan", () => {
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  const result = minimax(body, now);
  assert.equal(result.status, "ok");
  assert.equal(result.provider, "minimax");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
  const general = body.model_remains.find(row => row.model_name === "general");
  assert.equal(result.limits[0].usedPercent, 100 - general.current_interval_remaining_percent);
  assert.equal(result.limits[0].resetAt, general.end_time);
  assert.equal(result.limits[1].resetAt, general.weekly_end_time);
});

test("the reset time of a window is epoch milliseconds", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  const now = general.end_time - 1000;
  const result = minimax(body, now);
  assert.equal(result.limits[0].resetAt, general.end_time);
  assert.ok(result.limits[0].resetAt > 1e12, "the reset time is milliseconds, not seconds");
});

test("a reset time that is now is left out", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  general.end_time = 5000;
  const result = minimax(body, 5000);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"]);
});

test("the video bucket is not a quota and is left out", () => {
  const body = fixture("minimax-remains.json");
  const result = minimax(body, NOW);
  assert.ok(!result.limits.some(l => l.label === "video"));
});

test("a wrong key is an authentication error, not a quota", () => {
  const result = minimax(fixture("minimax-remains-auth-error.json"), NOW);
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Authentication error");
  assert.deepEqual(result.limits, []);
});

test("an answer without a general row is unavailable", () => {
  const body = fixture("minimax-remains.json");
  body.model_remains = body.model_remains.filter(row => row.model_name !== "general");
  const result = minimax(body, NOW);
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "Quota unavailable");
});

test("an answer that is not the documented shape is malformed", () => {
  assert.equal(minimax({ base_resp: { status_code: 0 } }, NOW).reason, "Malformed response");
  assert.equal(minimax(null, NOW).reason, "Malformed response");
  assert.equal(minimax({}, NOW).reason, "Malformed response");
  assert.equal(minimax({ base_resp: {} }, NOW).reason, "Malformed response");
  assert.equal(minimax({ base_resp: { status_code: "0" } }, NOW).reason, "Malformed response");
});

test("a status code of its own is not a quota", () => {
  const result = minimax({ base_resp: { status_code: 1001 } }, NOW);
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "Quota unavailable");
  assert.deepEqual(result.limits, []);
});

test("a window without a percentage is left out", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  delete general.current_interval_remaining_percent;
  const result = minimax(body, general.end_time - 1000);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"]);
});

test("a window whose percentage is not a number is left out", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  general.current_interval_remaining_percent = "56";
  const result = minimax(body, general.end_time - 1000);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"]);
});

test("a window whose reset time is not a number is left out", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  general.end_time = "1796688000000";
  const result = minimax(body, general.end_time - 1000);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"]);
});

test("a window whose reset time has passed is left out", () => {
  const body = fixture("minimax-remains.json");
  const general = body.model_remains.find(row => row.model_name === "general");
  general.end_time = 1000;
  const result = minimax(body, 2000);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"]);
});

test("without a key the MiniMax row says so instead of asking", async () => {
  const result = await quota("");
  assert.equal(result.status, "error");
  assert.match(result.reason, /key/);
});

test("a network failure is not a quota", async () => {
  const result = await withFetch(() => Promise.reject(new Error("offline")), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Network unavailable");
});

test("a request that never answers is given up on", async () => {
  reset();
  const result = await withFetch(() => new Promise(() => {}), () => quota("test-key", NOW, { after: soon }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Timed out");
  reset();
});

test("a body that never ends is given up on as well", async () => {
  reset();
  const res = { status: 200, ok: true, json: () => new Promise(() => {}) };
  const result = await withFetch(() => Promise.resolve(res), () => quota("test-key", NOW, { after: soon }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Timed out");
  reset();
});

test("a request that hangs is waited for, not repeated", async () => {
  reset();
  let calls = 0;
  await withFetch(() => { calls++; return new Promise(() => {}); }, async () => {
    await quota("test-key", NOW, { after: soon });
    await quota("test-key", NOW, { after: soon });
  });
  assert.equal(calls, 1, "the second call waits for the request that is running");
  reset();
});

test("the wait ends as soon as the answer is there", async () => {
  reset();
  let cancelled = false;
  const after = (ms, cb) => {
    const t = setTimeout(cb, ms);
    return { cancel: () => { cancelled = true; clearTimeout(t); } };
  };
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  await withFetch(() => Promise.resolve(answer(200, body)), () => quota("test-key", now, { after }));
  assert.equal(cancelled, true);
});

test("a window that reset while the answer was on its way is over", async () => {
  reset();
  const body = {
    base_resp: { status_code: 0 },
    model_remains: [{ model_name: "general", current_interval_remaining_percent: 50, end_time: NOW - 500 }],
  };
  // The request started before the reset, the answer came after it.
  const result = await withFetch(() => Promise.resolve(answer(200, body)), () => quota("test-key", NOW - 5000));
  assert.deepEqual(result.limits, [], "the window is compared with the time the answer arrived");
  assert.equal(result.status, "unavailable");
});

test("a request without a clock is not made", async () => {
  await assert.rejects(() => fetchMinimax("test-key", NOW), /clock/);
});

test("a rejected key is an authentication error", async () => {
  const result = await withFetch(() => Promise.resolve(answer(401)), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Authentication error");
});

test("a forbidden key is an authentication error", async () => {
  const result = await withFetch(() => Promise.resolve(answer(403)), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Authentication error");
});

test("a rate limit is told from a broken plan", async () => {
  const result = await withFetch(() => Promise.resolve(answer(429)), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Rate limited");
});

test("a provider that is down is an error", async () => {
  const result = await withFetch(() => Promise.resolve(answer(500)), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Provider error");
});

test("an answer that is not JSON is malformed", async () => {
  const result = await withFetch(() => Promise.resolve(answer(200)), () => quota("test-key"));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Malformed response");
});

test("an answer over HTTP becomes the quota of the plan", async () => {
  // The windows of an answer are compared with the time it arrived, so they
  // have to be in the future.
  const body = {
    base_resp: { status_code: 0 },
    model_remains: [{
      model_name: "general",
      current_interval_remaining_percent: 80,
      current_weekly_remaining_percent: 58,
      end_time: NOW + 3 * 3600 * 1000,
      weekly_end_time: NOW + 6 * 86400 * 1000,
    }],
  };
  const result = await withFetch(() => Promise.resolve(answer(200, body)), () => quota("test-key", NOW));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
  assert.equal(result.limits[0].usedPercent, 20);
});

test("the key goes into the header and nowhere else", async () => {
  let seen;
  await withFetch((url, options) => {
    seen = { url, options };
    return Promise.resolve(answer(401));
  }, () => quota("secret-key"));
  assert.equal(seen.url, MINIMAX_ENDPOINT);
  assert.ok(!seen.url.includes("secret-key"));
  assert.equal(seen.options.headers.Authorization, "Bearer secret-key");
  assert.ok(!JSON.stringify(seen.options.headers.Accept).includes("secret-key"));
});

test("the key is not in what an error says", async () => {
  const result = await withFetch(() => Promise.resolve(answer(401)), () => quota("secret-key"));
  assert.ok(!JSON.stringify(result).includes("secret-key"));
  const offline = await withFetch(() => Promise.reject(new Error("offline")), () => quota("secret-key"));
  assert.ok(!JSON.stringify(offline).includes("secret-key"));
});

test("the Command Code answer becomes the rolling and monthly windows", () => {
  const credits = fixture("commandcode-credits.json");
  const subscription = commandCodeSubscription(fixture("commandcode-subscriptions.json"));
  const now = NOW;
  const result = commandCode(credits, subscription, now);
  assert.equal(result.status, "ok");
  assert.equal(result.provider, "commandcode");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d", "30d"]);
  assert.ok(Math.abs(result.limits[0].usedPercent - (0.0235730838 / 14) * 100) < 0.0001);
  assert.ok(Math.abs(result.limits[1].usedPercent - (13.6003199915 / 35) * 100) < 0.0001);
  assert.ok(Math.abs(result.limits[2].usedPercent - ((70 - 38.4459491277) / 70) * 100) < 0.0001);
  assert.equal(result.limits[0].resetAt, 1796765780452);
  assert.equal(result.limits[2].resetAt, Date.parse("2026-12-25T22:09:01.000Z"));
});

test("the monthly grant in the answer wins over the plan table", () => {
  const credits = fixture("commandcode-credits.json");
  credits.credits.monthlyCreditsGranted = 40;
  const subscription = commandCodeSubscription(fixture("commandcode-subscriptions.json"));
  const result = commandCode(credits, subscription, NOW);
  const monthly = result.limits.find(l => l.label === "30d");
  assert.ok(Math.abs(monthly.usedPercent - ((40 - 38.4459491277) / 40) * 100) < 0.0001);
});

test("every supported Command Code plan has its pinned monthly grant", () => {
  const grants = {
    "individual-go": 10,
    "individual-go-v1": 10,
    "individual-goat": 70,
    "individual-pro": 30,
    "individual-pro-v1": 80,
    "individual-max": 150,
    "individual-ultra": 300,
  };
  const now = NOW;
  for (const [planId, grant] of Object.entries(grants)) {
    const credits = fixture("commandcode-credits.json");
    credits.credits.monthlyCredits = grant / 2;
    const result = commandCode(credits, { planId, currentPeriodEnd: null }, now);
    const monthly = result.limits.find(l => l.label === "30d");
    assert.ok(monthly, `${planId} has a monthly limit`);
    assert.equal(monthly.usedPercent, 50, planId);
  }
});

test("an unknown plan keeps the rolling windows without a monthly percentage", () => {
  const credits = fixture("commandcode-credits.json");
  const result = commandCode(credits, { planId: "not-in-the-table", currentPeriodEnd: null }, NOW);
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
});

test("a Command Code window without a usable used value is left out", () => {
  const now = NOW;
  for (const used of [undefined, null, -1, "not-a-number"]) {
    const credits = fixture("commandcode-credits.json");
    const window = credits.windowLimits.fiveHour;
    if (used === undefined) delete window.used; else window.used = used;
    const result = commandCode(credits, null, now);
    assert.deepEqual(result.limits.map(l => l.label), ["7d"], `used ${String(used)} is not 0%`);
  }
});

test("a Command Code window without a usable reset time is left out", () => {
  const now = NOW;
  for (const resetAt of [undefined, null, -1, "not-a-date", 0]) {
    const credits = fixture("commandcode-credits.json");
    const window = credits.windowLimits.fiveHour;
    if (resetAt === undefined) delete window.resetAt; else window.resetAt = resetAt;
    const result = commandCode(credits, null, now);
    assert.deepEqual(result.limits.map(l => l.label), ["7d"], `resetAt ${String(resetAt)} is not a time`);
  }
});

test("Command Code accepts numeric strings and both timestamp units", () => {
  const credits = fixture("commandcode-credits.json");
  credits.windowLimits.fiveHour.used = "0.5";
  credits.windowLimits.fiveHour.cap = "14";
  credits.windowLimits.fiveHour.resetAt = "1796765780";
  credits.windowLimits.weekly.used = "5";
  credits.windowLimits.weekly.cap = "35";
  credits.windowLimits.weekly.resetAt = new Date(1796901882462).toISOString();
  const result = commandCode(credits, null, NOW);
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
  assert.equal(result.limits[0].usedPercent, (0.5 / 14) * 100);
  assert.equal(result.limits[0].resetAt, 1796765780000);
  assert.equal(result.limits[1].resetAt, 1796901882462);
});

test("an answer without any usable Command Code window is unavailable", () => {
  const credits = fixture("commandcode-credits.json");
  delete credits.windowLimits.fiveHour;
  delete credits.windowLimits.weekly;
  const result = commandCode(credits, null, NOW);
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "Quota unavailable");
  assert.deepEqual(result.limits, []);
});

test("a Command Code window that ended before the answer arrived is over", () => {
  const credits = fixture("commandcode-credits.json");
  credits.windowLimits.fiveHour.resetAt = NOW - 1000;
  const result = commandCode(credits, null, NOW);
  assert.deepEqual(result.limits.map(l => l.label), ["7d"], "the window that ended is left out");
});

test("a Command Code window that is still open is kept", () => {
  const credits = fixture("commandcode-credits.json");
  credits.windowLimits.fiveHour.resetAt = NOW + 60 * 60 * 1000;
  const result = commandCode(credits, null, NOW);
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"], "the window that is open is kept");
});

test("an answer without a credits object is malformed", () => {
  assert.equal(commandCode({ windowLimits: {} }, null, NOW).reason, "Malformed response");
  assert.equal(commandCode(null, null, NOW).reason, "Malformed response");
});

test("Command Code reads credits and subscriptions with the key in the header", async () => {
  reset();
  const credits = livePlan(NOW);
  const subscriptions = fixture("commandcode-subscriptions.json");
  const seen = [];
  const result = await withFetch((url, options) => {
    seen.push({ url, options });
    return Promise.resolve(answer(200, url.endsWith("/credits") ? credits : subscriptions));
  }, () => commandQuota("secret-key", NOW));
  assert.equal(result.status, "ok");
  assert.deepEqual(seen.map(x => x.url).sort(), [COMMANDCODE_CREDITS_ENDPOINT, COMMANDCODE_SUBSCRIPTIONS_ENDPOINT].sort());
  for (const request of seen) {
    assert.equal(request.options.headers.Authorization, "Bearer secret-key");
    assert.ok(!request.url.includes("secret-key"));
  }
});

test("a failed subscription lookup keeps the rolling windows", async () => {
  reset();
  const credits = livePlan(NOW);
  const result = await withFetch(url => Promise.resolve(url.endsWith("/credits") ? answer(200, credits) : answer(500)),
    () => commandQuota("secret-key", NOW));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
});

test("a hanging subscription gives up on its shorter deadline", async () => {
  reset();
  const credits = livePlan(NOW);
  const delays = [];
  const after = (ms, cb) => {
    delays.push(ms);
    const t = setTimeout(cb, ms === COMMANDCODE_SUBSCRIPTION_TIMEOUT_MS ? 1 : 1000);
    return { cancel: () => clearTimeout(t) };
  };
  const result = await withFetch(url => url.endsWith("/credits")
    ? Promise.resolve(answer(200, credits))
    : new Promise(() => {}), () => commandQuota("secret-key", NOW, { after }));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
  assert.ok(delays.includes(COMMANDCODE_SUBSCRIPTION_TIMEOUT_MS));
  assert.ok(delays.includes(10000));
  reset();
});

test("a malformed subscription keeps the rolling windows", async () => {
  reset();
  const credits = livePlan(NOW);
  const result = await withFetch(url => Promise.resolve(url.endsWith("/credits")
    ? answer(200, credits)
    : answer(200, { success: true, data: { status: "active" } })),
  () => commandQuota("secret-key", NOW));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
});

test("a subscription with an unknown plan keeps the rolling windows", async () => {
  reset();
  const credits = livePlan(NOW);
  const subscriptions = { success: true, data: { planId: "not-in-the-table", status: "active", currentPeriodEnd: null } };
  const result = await withFetch(url => Promise.resolve(url.endsWith("/credits")
    ? answer(200, credits)
    : answer(200, subscriptions)),
  () => commandQuota("secret-key", NOW));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.limits.map(l => l.label), ["5h", "7d"]);
});

test("a rejected Command Code key is an authentication error", async () => {
  reset();
  const result = await withFetch(() => Promise.resolve(answer(401)), () => commandQuota("secret-key", NOW));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Authentication error");
});

test("a refresh that fails keeps the numbers that were there", () => {
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  const good = minimax(body, now);
  const failed = { provider: "minimax", plan: null, status: "error", reason: "Network unavailable", updatedAt: now, limits: [] };
  const merged = merge([good, commandCode(fixture("commandcode-credits.json"), null, now)], [failed, commandCode(fixture("commandcode-credits.json"), null, now)]);
  assert.equal(merged[0].status, "error");
  assert.equal(merged[0].reason, "Network unavailable");
  assert.equal(merged[0].stale, true);
  assert.deepEqual(merged[0].limits, good.limits, "the numbers of before are kept");
});

test("a refresh that works replaces the numbers", () => {
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  const old = { provider: "minimax", plan: null, status: "error", reason: "Network unavailable", updatedAt: now, limits: [] };
  const merged = merge([old], [minimax(body, now)]);
  assert.equal(merged[0].status, "ok");
  assert.equal(merged[0].stale, undefined);
  assert.deepEqual(merged[0].limits.map(l => l.label), ["5h", "7d"]);
});

test("a failure without numbers before it is only the failure", () => {
  const failed = { provider: "minimax", plan: null, status: "error", reason: "Timed out", updatedAt: 0, limits: [] };
  const merged = merge([], [failed]);
  assert.equal(merged[0].reason, "Timed out");
  assert.equal(merged[0].stale, undefined);
});

test("a second failure keeps the numbers as well", () => {
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  const good = minimax(body, now);
  const failed = { provider: "minimax", status: "error", reason: "Timed out", updatedAt: now, limits: [] };
  const once = merge([good], [failed]);
  assert.deepEqual(once[0].limits, good.limits, "the numbers are kept");
  assert.equal(once[0].stale, true);
  const twice = merge(once, [failed]);
  assert.deepEqual(twice[0].limits, good.limits, "the numbers are kept when it fails again");
  assert.equal(twice[0].stale, true);
  assert.equal(twice[0].reason, "Timed out");
});

test("an authoritative unavailable answer clears the old limits", () => {
  const good = { provider: "minimax", status: "ok", reason: null, updatedAt: 1, limits: [{ label: "5h", usedPercent: 20, resetAt: 2 }] };
  const unavailable = { provider: "minimax", status: "unavailable", reason: "Quota unavailable", updatedAt: 2, limits: [] };
  const merged = merge([good], [unavailable]);
  assert.equal(merged[0].status, "unavailable");
  assert.deepEqual(merged[0].limits, []);
  assert.equal(merged[0].stale, undefined);
});

test("ok to error to error keeps the last successful limits", () => {
  const good = { provider: "minimax", status: "ok", reason: null, updatedAt: 1, limits: [{ label: "5h", usedPercent: 20, resetAt: 2 }] };
  const failed = { provider: "minimax", status: "error", reason: "Timed out", updatedAt: 2, limits: [] };
  const once = merge([good], [failed]);
  const twice = merge(once, [failed]);
  assert.deepEqual(twice[0].limits, good.limits);
  assert.equal(twice[0].status, "error");
  assert.equal(twice[0].stale, true);
});

test("ok to error to ok replaces the old limits", () => {
  const old = { provider: "minimax", status: "ok", reason: null, updatedAt: 1, limits: [{ label: "5h", usedPercent: 20, resetAt: 2 }] };
  const failed = { provider: "minimax", status: "error", reason: "Timed out", updatedAt: 2, limits: [] };
  const fresh = { provider: "minimax", status: "ok", reason: null, updatedAt: 3, limits: [{ label: "7d", usedPercent: 60, resetAt: 4 }] };
  const merged = merge(merge([old], [failed]), [fresh]);
  assert.deepEqual(merged[0], fresh);
});

test("unavailable to error does not restore an unconfirmed quota", () => {
  const unavailable = { provider: "minimax", status: "unavailable", reason: "Quota unavailable", updatedAt: 1, limits: [] };
  const failed = { provider: "minimax", status: "error", reason: "Timed out", updatedAt: 2, limits: [] };
  const merged = merge([unavailable], [failed]);
  assert.deepEqual(merged[0].limits, []);
  assert.equal(merged[0].status, "error");
  assert.equal(merged[0].stale, undefined);
});
