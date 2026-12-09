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

test("24-hour times cover midnight through the last minute", () => {
  assert.equal(takeDue("ship @00:00", now).due, "2026-12-09 00:00");
  assert.equal(takeDue("ship @09:00", now).due, "2026-12-09 09:00");
  assert.equal(takeDue("ship @12:00", now).due, "2026-12-08 12:00");
  assert.equal(takeDue("ship @13:00", now).due, "2026-12-08 13:00");
  assert.equal(takeDue("ship @23:59", now).due, "2026-12-08 23:59");
  assert.equal(takeDue("ship @today 09:00", now).due, "2026-12-08 09:00");
});

test("a bare hour after a day follows the documented shorthand", () => {
  assert.equal(takeDue("ship @fri 0", now).due, "2026-12-11 00:00");
  assert.equal(takeDue("ship @fri 1", now).due, "2026-12-11 13:00");
  assert.equal(takeDue("ship @fri 7", now).due, "2026-12-11 19:00");
  assert.equal(takeDue("ship @fri 8", now).due, "2026-12-11 08:00");
  assert.equal(takeDue("ship @fri 9", now).due, "2026-12-11 09:00");
  assert.equal(takeDue("ship @fri 12", now).due, "2026-12-11 12:00");
  assert.equal(takeDue("ship @fri 13", now).due, "2026-12-11 13:00");
  assert.equal(takeDue("ship @fri 23", now).due, "2026-12-11 23:00");
  assert.match(takeDue("ship @fri 24", now).error, /Invalid due time/);
});

test("tonight stays today even after its nominal time has passed", () => {
  const evening = new Date(2026, 11, 8, 19, 0), late = new Date(2026, 11, 8, 21, 0);
  assert.equal(takeDue("ship @tonight", evening).due, "2026-12-08 20:00");
  assert.equal(takeDue("ship @tonight", late).due, "2026-12-08 20:00");
  assert.equal(takeDue("ship @20:00", late).due, "2026-12-09 20:00");
  assert.equal(takeDue("ship @8pm", late).due, "2026-12-09 20:00");
  assert.equal(takeDue("ship @eod", late).due, "2026-12-09 17:00");
  assert.equal(takeDue("ship @morning", late).due, "2026-12-09 09:00");
});

test("invalid 24-hour values are rejected", () => {
  assert.match(takeDue("ship @24:00", now).error, /Invalid due time/);
  assert.match(takeDue("ship @12:60", now).error, /Invalid due time/);
});

test("an @word that is not a date stays task text", () => {
  assert.deepEqual(takeDue("mail @ops", now), { text: "mail @ops", due: null, matched: false });
  assert.deepEqual(takeDue("mail @ops @tomorrow", now), { text: "mail @ops", due: "2026-12-09", matched: true });
});

test("a weekday is a whole word, and only that", () => {
  // 2026-12-08 is a Tuesday, so every day comes after it.
  const days = [
    ["sun", "sunday", "2026-12-13"],
    ["mon", "monday", "2026-12-14"],
    ["tue", "tuesday", "2026-12-15"],
    ["wed", "wednesday", "2026-12-09"],
    ["thu", "thursday", "2026-12-10"],
    ["fri", "friday", "2026-12-11"],
    ["sat", "saturday", "2026-12-12"],
  ];
  for (const [short, full, due] of days) {
    assert.deepEqual(takeDue(`ship @${short}`, now), { text: "ship", due, matched: true }, short);
    assert.deepEqual(takeDue(`ship @${full}`, now), { text: "ship", due, matched: true }, full);
    // The word only starts like a day: it is an ordinary word of the task.
    const word = `${short}itor`;
    assert.deepEqual(takeDue(`Check @${word} logs`, now), { text: `Check @${word} logs`, due: null, matched: false }, word);
    const longer = `${full}ish`;
    assert.deepEqual(takeDue(`Check @${longer} logs`, now), { text: `Check @${longer} logs`, due: null, matched: false }, longer);
  }
});

test("a word that starts like a day keeps the task text intact", () => {
  for (const word of ["monitor", "monkey", "tuesdayish", "wednesdaywar", "thursdaynight", "fridaynight", "saturdaycare", "sundaybest"]) {
    assert.deepEqual(takeDue(`Check @${word} logs`, now), { text: `Check @${word} logs`, due: null, matched: false }, word);
  }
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
