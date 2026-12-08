import assert from "node:assert/strict";
import test from "node:test";
import { dateSuggestions, dueEditArgs, dueWords, takeDue, validStorageDate } from "./date.js";

const now = new Date(2026, 11, 8, 10, 0);

test("storage dates are strict and do not normalize impossible days", () => {
  assert.equal(validStorageDate("2026-02-28"), true);
  assert.equal(validStorageDate("2024-02-29"), true);
  assert.equal(validStorageDate("2026-02-29"), false);
  assert.equal(validStorageDate("2026-02-31"), false);
  assert.equal(validStorageDate("2026-12-08 24:00"), false);
});

test("invalid explicit dates are errors, not text and not another date", () => {
  const result = takeDue("fix @2026-02-31", now);
  assert.equal(result.matched, true);
  assert.match(result.error, /Invalid due date/);
  assert.equal(result.due, null);
  assert.match(takeDue("fix @today 25:99", now).error, /Invalid due time/);
});

test("the small date language is deterministic with an injected clock", () => {
  assert.deepEqual(takeDue("ship @tomorrow", now), { text: "ship", due: "2026-12-09", matched: true });
  assert.deepEqual(takeDue("ship @fri 9am", now), { text: "ship", due: "2026-12-11 09:00", matched: true });
  assert.deepEqual(takeDue("ship @14:30", now), { text: "ship", due: "2026-12-08 14:30", matched: true });
  assert.deepEqual(takeDue("ship @nextweek", now), { text: "ship", due: "2026-12-14", matched: true });
  assert.deepEqual(takeDue("ship @eom", now), { text: "ship", due: "2026-12-31", matched: true });
});

test("an @word that is not a date stays task text", () => {
  assert.deepEqual(takeDue("mail @ops", now), { text: "mail @ops", due: null, matched: false });
  assert.deepEqual(takeDue("mail @ops @tomorrow", now), { text: "mail @ops", due: "2026-12-09", matched: true });
});

test("date suggestions stay within the small documented vocabulary", () => {
  assert.deepEqual(dateSuggestions("@to", now).map((entry) => entry.label), ["today", "tomorrow", "tonight"]);
  assert.ok(dateSuggestions("@fr", now).some((entry) => entry.label === "fri"));
});

test("due text is formatted without changing the stored value", () => {
  assert.equal(dueWords("2026-12-09", now), "tomorrow");
  assert.match(dueWords("2026-12-09 15:00", now), /tomorrow/i);
});

test("editing keeps, sets or clears a due date explicitly", () => {
  assert.deepEqual(dueEditArgs(false, null, false), []);
  assert.deepEqual(dueEditArgs(false, null, true), ["--due", ""]);
  assert.deepEqual(dueEditArgs(true, "2026-12-10", false), ["--due", "2026-12-10"]);
});
