// What Go to File makes of the listing ripgrep gave it: how much of it there is, and what a
// query finds in it.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const MATCH = new URL("../../dot_config/herdr-app/mods/go-to-file/match.js", import.meta.url);
const { read, index, rank, parse, pattern } = functionsFrom(MATCH, {}, ["read", "index", "rank", "parse", "pattern"]);

// What the listing program said: the repository's top folder, the folder asked, the files (each
// ended by a byte of its own, so that a name may hold a line break), and an empty line that
// says the answer is whole.
const listed = (paths, top = "", under = "") =>
  `${top}\n${under}\n${paths.map((p) => `./${p}`).join("\0")}${paths.length ? "\0" : ""}\n`;

test("the files that were listed are the files that are there", () => {
  const got = read(listed(["src/main.js", "src/util.js", "README.md"]), "/work");
  assert.deepEqual([...got.paths], ["src/main.js", "src/util.js", "README.md"]);
  assert.equal(got.cut, false);
  assert.equal(got.root, "/work");
});

test("a listing with more files than are asked for says that it was cut", () => {
  const paths = Array.from({ length: 30 }, (_, i) => `file${i}.txt`);
  const got = read(listed(paths), "/work", 10);
  assert.equal(got.paths.length, 10);
  assert.equal(got.cut, true);
});

test("a listing that was cut short says so", () => {
  const got = read("top\nunder\n./src/main.js\0./src/util.js\0", "/work");
  assert.equal(got.cut, true);
  assert.deepEqual([...got.paths], ["src/main.js", "src/util.js"]);
});

test("a listing that was cut in the middle of a name does not have that name", () => {
  const got = read("top\nunder\n./src/main.js\0./src/ut", "/work");
  assert.equal(got.cut, true);
  assert.deepEqual([...got.paths], ["src/main.js"]);
});

test("a name with a line break in it is one name", () => {
  const got = read(listed(["a file\nwith a break.txt", "b.txt"]), "/work");
  assert.equal(got.cut, false);
  assert.deepEqual([...got.paths], ["a file\nwith a break.txt", "b.txt"]);
});

test("a query finds a file in a list that is not the whole project", () => {
  // The listing was cut short: only these files are known.
  const paths = ["src/main.js", "src/util.js", "docs/readme.md"];
  const ix = index(paths);
  const got = rank(ix, ["util"]);
  assert.deepEqual([...got.rows].map((i) => paths[i]), ["src/util.js"]);
  assert.equal(got.total, 1);
});

test("a query that matches nothing in what is known finds nothing", () => {
  const ix = index(["src/main.js", "src/util.js"]);
  const got = rank(ix, ["nothing"]);
  assert.deepEqual([...got.rows], []);
  assert.equal(got.total, 0);
});

test("a query with no words in it gives the files that are there", () => {
  const paths = ["a.js", "b.js", "c.js"];
  const ix = index(paths);
  const got = rank(ix, []);
  assert.deepEqual([...got.rows].map((i) => paths[i]), paths);
  assert.equal(got.total, 3);
});

test("a query is words, and a line and a column", () => {
  const got = parse("  main.js:12:5 ");
  assert.deepEqual([...got.terms], ["main.js"]);
  assert.equal(got.line, 12);
  assert.equal(got.column, 5);
});

test("a word is a pattern that means itself", () => {
  assert.equal(pattern("ab"), "a.*b");
  assert.equal(pattern("a.b"), "a.*\\x{2e}.*b");
});
