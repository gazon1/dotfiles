import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const fixture = name => readFileSync(new URL(`./fixtures/providers/${name}`, import.meta.url), "utf8");
const json = name => JSON.parse(fixture(name));
const jsonl = name => fixture(name).trim().split("\n").map(line => JSON.parse(line));

test("the MiniMax success fixture has the fields the adapter may read", () => {
  const data = json("minimax-remains.json");
  assert.equal(data.base_resp.status_code, 0);
  const general = data.model_remains.find(row => row.model_name === "general");
  assert.ok(general);
  for (const key of ["current_interval_remaining_percent", "current_weekly_remaining_percent", "start_time", "end_time", "weekly_start_time", "weekly_end_time"]) {
    assert.equal(typeof general[key], "number", key);
  }
  assert.ok(data.model_remains.every(row => typeof row.current_interval_status === "number"));
});

test("the MiniMax auth failure keeps its HTTP 200 application error", () => {
  assert.equal(json("minimax-remains-auth-error.json").base_resp.status_code, 1004);
});

test("the completed Command Code fixture ends in an assistant message with usage", () => {
  const records = jsonl("commandcode-session-completed.jsonl");
  assert.equal(records[0].type, "session");
  assert.equal(records[0].version, 3);
  const last = records.at(-1);
  assert.equal(last.type, "message");
  assert.equal(last.message.role, "assistant");
  assert.equal(typeof last.usage.outputTokens, "number");
  assert.ok(last.parentId);
});

test("the incomplete Command Code fixture has no assistant record", () => {
  const records = jsonl("commandcode-session-incomplete.jsonl");
  assert.equal(records[0].type, "session");
  assert.ok(records.slice(1).every(record => record.type === "message" && record.message.role === "user"));
});

test("provider fixtures contain no real keys, accounts or home paths", () => {
  const text = [
    fixture("minimax-remains.json"),
    fixture("minimax-remains-auth-error.json"),
    fixture("commandcode-session-completed.jsonl"),
    fixture("commandcode-session-incomplete.jsonl"),
  ].join("\n");
  for (const forbidden of [/sk-cp-/, /sk-api-/, /user_\w+/, /\/home\/max/, /maxdrobin/i]) {
    assert.doesNotMatch(text, forbidden);
  }
});
