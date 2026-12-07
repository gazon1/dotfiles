// What the Search panel makes of what ripgrep answered: where a match is in the text, what a
// replacement makes of it, and when the file is no longer what was searched.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/search.js", import.meta.url);
const { units, parse, apply, reason } = functionsFrom(SEARCH, {}, ["units", "parse", "apply", "reason"]);

// What ripgrep answered, in its own JSON: one record a line, and a summary at the end.
const answered = (records, whole = true) =>
  records.map((r) => JSON.stringify(r)).join("\n") + "\n" + (whole ? '{"data":{"stats":{}},"type":"summary"}\n' : "");
const match = (path, line, text, start, end, hit) => ({
  type: "match",
  data: { path: { text: path }, lines: { text }, line_number: line, submatches: [{ match: { text: hit }, start, end }] },
});

test("a byte offset is a place in the text, whatever the text is", () => {
  // "héllo wörld": the second word begins at the seventh byte and the sixth letter.
  assert.deepEqual(Array.from(units("héllo wörld", [7, 13])), [6, 11]);
  // A character outside the basic plane takes four bytes and two letters.
  assert.deepEqual(Array.from(units("a\u{1f600}b", [1, 5])), [1, 3]);
});

test("a match in a text that is not plain ASCII is found where it is", () => {
  const out = answered([match("./a.txt", 1, "héllo wörld\n", 7, 13, "wörld")]);
  const got = parse(out);
  assert.equal(got.files.length, 1);
  const [one] = got.files[0].matches;
  assert.equal(one.hit, "wörld");
  assert.equal(one.start, 6);
  assert.equal(one.end, 11);
  assert.equal(one.line, 1);
  assert.equal(got.capped, false);
});

test("a match in a text with a character outside the basic plane is found where it is", () => {
  const out = answered([match("./a.txt", 1, "a\u{1f600}b\n", 1, 5, "\u{1f600}")]);
  const [one] = parse(out).files[0].matches;
  assert.equal(one.start, 1);
  assert.equal(one.end, 3);
});

test("what ripgrep says went wrong is said in one line", () => {
  assert.equal(reason("rg: pattern is not a valid regex\n"), "pattern is not a valid regex");
});

test("a replacement is made in the text", () => {
  const edits = [{ line: 1, start: 6, end: 11, hit: "wörld", to: "there", full: "héllo wörld" }];
  const got = apply("héllo wörld\n", edits);
  assert.equal(got.text, "héllo there\n");
  assert.equal(got.count, 1);
});

test("a replacement in a text with a character outside the basic plane is made where it is", () => {
  const edits = [{ line: 1, start: 1, end: 3, hit: "\u{1f600}", to: "x", full: "a\u{1f600}b" }];
  const got = apply("a\u{1f600}b", edits);
  assert.equal(got.text, "axb");
  assert.equal(got.count, 1);
});

test("nothing is replaced when the file is no longer what was searched", () => {
  // The line is not what was found.
  const edits = [{ line: 1, start: 6, end: 11, hit: "wörld", to: "there", full: "héllo wörld" }];
  assert.deepEqual({ ...apply("héllo wärld\n", edits) }, { stale: true });
  // The match is not where it was found.
  const moved = [{ line: 1, start: 0, end: 5, hit: "wörld", to: "there", full: "héllo wörld" }];
  assert.deepEqual({ ...apply("héllo wörld\n", moved) }, { stale: true });
  // The line is not there at all.
  const gone = [{ line: 9, start: 0, end: 1, hit: "x", to: "y", full: null }];
  assert.deepEqual({ ...apply("héllo wörld\n", gone) }, { stale: true });
});

test("a result that was cut short says so", () => {
  const out = answered([match("./a.txt", 1, "one\n", 0, 3, "one")], false);
  assert.equal(parse(out).capped, true);
});
