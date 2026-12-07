// What the Search panel makes of what ripgrep answered: where a match is in the text, what a
// replacement makes of it, and when the file is no longer what was searched.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/search.js", import.meta.url);
const { units, parse, apply, reason } = functionsFrom(SEARCH, {}, ["units", "parse", "apply", "reason"]);
const { globs: globsOf, literal } = functionsFrom(SEARCH, {}, ["globs", "literal"]);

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

test("the summary is read, whichever way ripgrep writes it", () => {
  const one = match("./a.txt", 1, "one\n", 0, 3, "one");
  // Ripgrep 16 writes the summary with the data first, the older ones with the type first.
  // It is the summary either way, and a search that has one is whole.
  const old = JSON.stringify({ type: "summary", data: { stats: {} } });
  const out = JSON.stringify(one) + "\n" + old + "\n";
  assert.equal(parse(out).capped, false, "the summary says the answer is whole");
  assert.equal(parse(out).count, 1);
});

test("a summary that was cut short says nothing", () => {
  // The output was cut in the middle of the summary: it says nothing about the whole answer.
  const out = JSON.stringify(match("./a.txt", 1, "one\n", 0, 3, "one")) + "\n" + '{"data":{"stats":{}},"typ';
  assert.equal(parse(out).capped, true);
});

test("a match in a file that is not UTF-8 is not lost quietly", () => {
  // A path or a line that is not UTF-8 comes as bytes: there is no text to show, and no
  // place to replace it. The match is counted, so that the list is not passed off as
  // everything that was found.
  const bytes = { type: "match", data: { path: { bytes: "Li9h" }, lines: { bytes: "b25l" }, line_number: 1, submatches: [{ match: { text: "one" }, start: 0, end: 3 }] } };
  const out = answered([bytes, match("./b.txt", 1, "two\n", 0, 3, "two")]);
  const got = parse(out);
  assert.equal(got.skipped, 1, "the match that could not be shown is counted");
  assert.equal(got.count, 1);
  assert.deepEqual(Array.from(got.files, (f) => f.path), ["b.txt"]);
});

test("a file with exactly the limit of lines is not cut, and one more line is", () => {
  // A file with exactly 500 matched lines is whole: it is not cut, and the list says so.
  const many = (n) => Array.from({ length: n }, (_, i) => match("./a.txt", i + 1, "one\n", 0, 3, "one"));
  assert.equal(parse(answered(many(500))).capped, false, "exactly the limit is not a cut");
  assert.equal(parse(answered(many(501))).capped, true, "one line more is a cut");
});

test("a search with exactly the limit of matches is not a cut, and one more match is", () => {
  const one = match("./a.txt", 1, "one\n", 0, 3, "one");
  // 2000 matches, one to a line: the list is whole.
  const whole = Array.from({ length: 2000 }, (_, i) => match("./f" + i + ".txt", 1, "one\n", 0, 3, "one"));
  assert.equal(parse(answered(whole)).capped, false, "exactly the limit is not a cut");
  assert.equal(parse(answered([...whole, one])).capped, true, "one match more is a cut");
});

test("a name with a comma in it is one name, and not a pattern", () => {
  // The filter field is a list of names, split on the commas that end a name. A comma in a
  // name is written behind a backslash, and stays the comma it is: a name of another folder
  // is not let in by it.
  assert.equal(literal("reports,old"), "reports\\,old");
  const globs = globsOf(literal("reports,old"), false);
  assert.deepEqual(Array.from(globs), ["**/reports,old", "**/reports,old/**"]);
  assert.ok(!globs.some((g) => g.includes("?")), "the comma is not a wildcard");
});
