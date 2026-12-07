import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MINIMAX_ENDPOINT, commandCode, fetchMinimax, merge, minimax, reset } from "./providers.js";

const fixture = name => JSON.parse(readFileSync(new URL(`../../../../docs/tests/fixtures/providers/${name}`, import.meta.url), "utf8"));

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

// The request, with the clock of the tests.
const quota = (key, now, options = {}) => fetchMinimax(key, now, { after: soon, ...options });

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
  const result = minimax(body, Date.now());
  assert.ok(!result.limits.some(l => l.label === "video"));
});

test("a wrong key is an authentication error, not a quota", () => {
  const result = minimax(fixture("minimax-remains-auth-error.json"), Date.now());
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Authentication error");
  assert.deepEqual(result.limits, []);
});

test("an answer without a general row is unavailable", () => {
  const body = fixture("minimax-remains.json");
  body.model_remains = body.model_remains.filter(row => row.model_name !== "general");
  const result = minimax(body, Date.now());
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "Quota unavailable");
});

test("an answer that is not the documented shape is malformed", () => {
  assert.equal(minimax({ base_resp: { status_code: 0 } }, Date.now()).reason, "Malformed response");
  assert.equal(minimax(null, Date.now()).reason, "Malformed response");
  assert.equal(minimax({}, Date.now()).reason, "Malformed response");
  assert.equal(minimax({ base_resp: {} }, Date.now()).reason, "Malformed response");
  assert.equal(minimax({ base_resp: { status_code: "0" } }, Date.now()).reason, "Malformed response");
});

test("a status code of its own is not a quota", () => {
  const result = minimax({ base_resp: { status_code: 1001 } }, Date.now());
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
  const result = await withFetch(() => new Promise(() => {}), () => quota("test-key", Date.now(), { after: soon }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Timed out");
  reset();
});

test("a body that never ends is given up on as well", async () => {
  reset();
  const res = { status: 200, ok: true, json: () => new Promise(() => {}) };
  const result = await withFetch(() => Promise.resolve(res), () => quota("test-key", Date.now(), { after: soon }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "Timed out");
  reset();
});

test("a request that hangs is waited for, not repeated", async () => {
  reset();
  let calls = 0;
  await withFetch(() => { calls++; return new Promise(() => {}); }, async () => {
    await quota("test-key", Date.now(), { after: soon });
    await quota("test-key", Date.now(), { after: soon });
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
    model_remains: [{ model_name: "general", current_interval_remaining_percent: 50, end_time: Date.now() - 500 }],
  };
  // The request started before the reset, the answer came after it.
  const result = await withFetch(() => Promise.resolve(answer(200, body)), () => quota("test-key", Date.now() - 5000));
  assert.deepEqual(result.limits, [], "the window is compared with the time the answer arrived");
  assert.equal(result.status, "unavailable");
});

test("a request without a clock is not made", async () => {
  await assert.rejects(() => fetchMinimax("test-key", Date.now()), /clock/);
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
      end_time: Date.now() + 3 * 3600 * 1000,
      weekly_end_time: Date.now() + 6 * 86400 * 1000,
    }],
  };
  const result = await withFetch(() => Promise.resolve(answer(200, body)), () => quota("test-key", Date.now()));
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

test("Command Code has no documented source and says so", () => {
  const result = commandCode(Date.now());
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "Unavailable");
  assert.deepEqual(result.limits, []);
});

test("a refresh that fails keeps the numbers that were there", () => {
  const body = fixture("minimax-remains.json");
  const now = body.model_remains.find(row => row.model_name === "general").end_time - 1000;
  const good = minimax(body, now);
  const failed = { provider: "minimax", plan: null, status: "error", reason: "Network unavailable", updatedAt: now, limits: [] };
  const merged = merge([good, commandCode(now)], [failed, commandCode(now)]);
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
