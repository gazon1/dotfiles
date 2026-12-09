// What the Timeline does with the file of a session: where the next read
// starts, what is kept of what was read, and when the session that is open
// has to be closed. The reading of the files themselves is in
// timeline-read.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { closes, shows, transcript } from "../../dot_config/herdr-app/mods/over9k-prompts/reader.js";
import { records, startsTurn } from "../../dot_config/herdr-app/mods/over9k-prompts/commandcode.js";

const line = text => JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
// A record of the model: it does not begin a turn.
const answer = text => JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }) + "\n";

// What the helper says about a range of bytes: the text of the whole lines of
// it, the place where the last of them ends, and the state of the lines.
const range = (text, { end = null, first = false, state = "whole" } = {}) => ({
  end: end ?? Buffer.byteLength(text, "utf8"),
  state,
  first,
  text,
});

test("the first read of a long file starts at its end", () => {
  const t = transcript(100, records);
  const plan = t.plan({ size: 1000 });
  assert.equal(plan.from, 900);
  assert.equal(plan.reset, false);
});

test("a file that is shorter than the window is read from the beginning", () => {
  const t = transcript(1000, records);
  const plan = t.plan({ size: 50 });
  assert.equal(plan.from, 0);
  assert.equal(plan.reset, false);
});

test("what was read is not read again", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  const first = t.plan({ size: Buffer.byteLength(raw) });
  t.accept(first, range(raw));
  assert.equal(t.offset, Buffer.byteLength(raw));
  // The file grew: only what was written since the last read is read.
  const next = t.plan({ size: Buffer.byteLength(raw) + 10 });
  assert.equal(next.from, Buffer.byteLength(raw));
  assert.equal(next.reset, false);
});

test("a file that was replaced is read again", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  t.accept(t.plan({ size: Buffer.byteLength(raw) }), range(raw));
  // The file is shorter than what was read of it: it is a new file.
  const plan = t.plan({ size: 10 });
  assert.equal(plan.reset, true);
  assert.equal(plan.from, 0);
  t.accept(plan, range(line("other")));
  // What was read of the old file is gone.
  assert.equal(t.records.length, 1);
  assert.equal(t.records[0].message.content[0].text, "other");
});

test("a file that is another file is read again, whatever its size says", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  t.accept(t.plan({ size: Buffer.byteLength(raw), identity: "1:2" }), range(raw));
  // Another file is at the place of the one that was read. Its size says
  // nothing about that: the identity of the file says it.
  const same = t.plan({ size: Buffer.byteLength(raw), identity: "3:4" });
  assert.equal(same.reset, true);
  t.accept(same, range(line("other")));
  // A file that is bigger than what was read of it is another file too.
  const bigger = t.plan({ size: Buffer.byteLength(raw) * 2, identity: "5:6" });
  assert.equal(bigger.reset, true);
});

test("a file that is the same file is not read again", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  t.accept(t.plan({ size: Buffer.byteLength(raw), identity: "1:2" }), range(raw));
  // The same file, bigger: it was written to, and not replaced.
  const plan = t.plan({ size: Buffer.byteLength(raw) * 2, identity: "1:2" });
  assert.equal(plan.reset, false);
  assert.equal(plan.from, Buffer.byteLength(raw));
});

test("a read that started in the middle of a line leaves that line out", () => {
  const t = transcript(1000, records);
  // The read starts in the middle of the first line: that line is half a
  // line, and half a line is not a record.
  const plan = { from: 5, reset: false };
  t.accept(plan, range(line("whole"), { first: true }));
  assert.equal(t.records.length, 1);
  assert.equal(t.records[0].message.content[0].text, "whole");
});

test("a range that holds no whole line and starts in the middle of one says that a record was cut off", () => {
  const t = transcript(1000, records);
  // The window of the first read cut a record of the file, and the range
  // holds no whole line at all: the record is bigger than the window, and
  // the window has to grow.
  const res = t.accept({ from: 5, reset: false }, { end: 4, state: "none", first: true, text: "" });
  assert.equal(res.truncated, true);
  assert.equal(res.hasCompleteLine, false);
});

test("a range that holds whole lines is not cut off", () => {
  const t = transcript(1000, records);
  // The range holds whole lines: the window is big enough for what is in it,
  // and the file is not read again with a wider one.
  const res = t.accept({ from: 5, reset: false }, range(line("whole"), { first: true }));
  assert.equal(res.truncated, false);
  assert.equal(res.hasCompleteLine, true);
});

test("a range that holds no whole line does not grow the window", () => {
  const t = transcript(1000, records);
  // The file ends in the middle of a line: the line is not whole yet, and it
  // is read again when it is whole. The window is not at fault.
  const res = t.accept({ from: 0, reset: false }, { end: 0, state: "none", first: false, text: "" });
  assert.equal(res.truncated, false);
  assert.equal(res.hasCompleteLine, false);
  assert.equal(res.hasIncompleteTail, true);
  assert.equal(t.offset, 0);
  assert.equal(t.records.length, 0);
});

test("a file that is read whole keeps its first line", () => {
  const t = transcript(1000, records);
  const raw = line("first") + line("second");
  t.accept(t.plan({ size: Buffer.byteLength(raw) }), range(raw));
  assert.equal(t.records.length, 2);
});

test("a record that was written after the last read is read", () => {
  const t = transcript(1000, records);
  const first = line("one");
  t.accept(t.plan({ size: Buffer.byteLength(first) }), range(first));
  assert.deepEqual(t.records.map(r => r.message.content[0].text), ["one"]);
  // The file grew by a whole record: the read starts after the last line that
  // was read, and that record is not left out.
  const second = line("two");
  const plan = t.plan({ size: Buffer.byteLength(first) + Buffer.byteLength(second) });
  assert.equal(plan.from, Buffer.byteLength(first));
  t.accept(plan, range(second));
  assert.deepEqual(t.records.map(r => r.message.content[0].text), ["one", "two"]);
});

test("the offset is the number of the bytes that were read", () => {
  const t = transcript(1000, records);
  const raw = line("привет");
  // The helper counts the bytes of the file: the text alone does not say how
  // many bytes it was, and a read that starts in the middle of a character
  // decodes that character wrong.
  const bytes = Buffer.byteLength(raw, "utf8");
  t.accept(t.plan({ size: bytes }), range(raw));
  assert.equal(t.offset, bytes);
  assert.ok(bytes > raw.length);
});

test("a read that starts in the middle of a character does not move the offset past the file", () => {
  const t = transcript(1000, records);
  // The read starts in the middle of a character: the character is decoded
  // wrong, and the text of the read says less than the file has.
  const end = 1000;
  t.accept({ from: 500, reset: false }, range(line("whole"), { end, first: true }));
  // The offset is the place of the last whole line, and not the length of the
  // text that was decoded.
  assert.equal(t.offset, end);
});

test("a read that holds no whole line does not move the offset", () => {
  const t = transcript(1000, records);
  // The last line of the file is not whole yet: it is not read, and the
  // offset stays where it was.
  t.accept({ from: 5, reset: false }, { end: 4, state: "none", first: false, text: "" });
  assert.equal(t.offset, 5);
  assert.equal(t.records.length, 0);
});

test("the state of the reader is one thing", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  t.accept(t.plan({ size: Buffer.byteLength(raw), identity: "1:2" }), range(raw));
  const snap = t.snapshot();
  assert.equal(snap.offset, Buffer.byteLength(raw));
  assert.equal(snap.identity, "1:2");
  assert.equal(snap.records, 1);
  assert.equal(snap.window, 1000);
});

test("the history of a long session does not grow for ever", () => {
  // The reader keeps a bound of the records of a transcript: a session of a
  // long day is not kept in memory whole.
  const t = transcript(1000000, records, startsTurn, 10);
  const raw = Array.from({ length: 40 }, (_, i) => line("q" + i)).join("");
  t.accept(t.plan({ size: Buffer.byteLength(raw) }), range(raw));
  // The records that are kept are the last ones.
  assert.ok(t.records.length <= 10);
  assert.equal(t.records.at(-1).message.content[0].text, "q39");
});

test("the history of a long session is cut at the beginning of a turn", () => {
  // The cut is made at a record that begins a turn, so that the turn that is
  // shown first keeps its question, and the chain of the records of it is
  // whole.
  const t = transcript(1000000, records, startsTurn, 10);
  const raw = Array.from({ length: 40 }, (_, i) => line("q" + i)).join("");
  t.accept(t.plan({ size: Buffer.byteLength(raw) }), range(raw));
  // The first record that is kept begins a turn.
  assert.equal(startsTurn(t.records[0]), true);
});

test("a turn that is longer than the limit keeps its question", () => {
  // One question, and many records that answer it: the turn is longer than
  // the limit of the records that are kept, and its question is not let go.
  const t = transcript(1000000, records, startsTurn, 10);
  const raw = line("the question") + Array.from({ length: 30 }, (_, i) => answer("a" + i)).join("");
  t.accept(t.plan({ size: Buffer.byteLength(raw) }), range(raw));
  // The question of the turn is the first thing that is kept, and the panel
  // is told that the history is cut.
  assert.equal(t.records[0].message.content[0].text, "the question");
  assert.equal(t.snapshot().truncated, true);
});

test("the session of another project is closed", () => {
  assert.equal(closes("/home/a/project", "/home/b/project"), true);
  assert.equal(closes("/home/a/project", "/home/a/project"), false);
  // An unknown focus closes nothing: there is no other project to show.
  assert.equal(closes("/home/a/project", null), false);
  // A session whose project is not known is closed: it is not shown in the
  // place of a project it may not belong to.
  assert.equal(closes(null, "/home/b/project"), true);
});

test("a session whose project is known is shown", () => {
  assert.equal(shows("/home/a/project", "/home/b/project"), true);
  // A session whose project is not known is not shown in the place of a
  // project that is focused.
  assert.equal(shows(null, "/home/b/project"), false);
  // There is no other project to show it in the place of.
  assert.equal(shows(null, null), true);
});

test("a window that holds no message at all is doubled", () => {
  const t = transcript(100, records);
  assert.equal(t.plan({ size: 1000 }).from, 900);
  // The file ends with a record that is bigger than the window: the window
  // grows, and the file is read again from a wider place.
  const wider = t.grow(1000);
  assert.equal(wider.from, 800);
  assert.equal(wider.reset, true);
  assert.equal(t.grow(1000).from, 600);
  assert.equal(t.grow(1000).from, 200);
  assert.equal(t.grow(1000).from, 0);
  // The window never grows past the size of the file.
  assert.equal(t.grow(1000), null);
});

test("a window that is read again holds nothing of the first read", () => {
  const t = transcript(100, records);
  t.accept({ from: 1, reset: false }, range(line("one")));
  assert.equal(t.records.length, 1);
  const wider = t.grow(1000);
  assert.equal(wider.reset, true);
  t.accept(wider, range(line("one") + line("two")));
  // The record of the first read is not there twice: the window was read
  // again, and the reader starts over.
  assert.equal(t.records.length, 2);
  assert.equal(t.records[0].message.content[0].text, "one");
  assert.equal(t.records[1].message.content[0].text, "two");
});

test("a window that holds no message is known", () => {
  const t = transcript(1000, records);
  // A line that is not whole yet is not a record.
  t.accept({ from: 5, reset: false }, { end: 4, state: "none", first: false, text: "" });
  assert.equal(t.records.length, 0);
});

test("the identity of a file is kept until the reset is applied", () => {
  const t = transcript(1000, records);
  const raw = line("hello");
  t.accept(t.plan({ size: Buffer.byteLength(raw), identity: "1:2" }), range(raw));
  // Another file is at the place of the one that was read: it is read again.
  const plan = t.plan({ size: Buffer.byteLength(raw), identity: "3:4" });
  assert.equal(plan.reset, true);
  // The read did not happen: the next read says the same thing, and the file
  // is not forgotten.
  const again = t.plan({ size: Buffer.byteLength(raw), identity: "3:4" });
  assert.equal(again.reset, true);
});
