// What the Search panel runs: a search that finds something, a search that failed, and a search
// that could not look everywhere. The shell is run as the app runs it, with ripgrep itself.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

const OPS = new URL("../../dot_config/herdr-app/mods/project-search/ops.js", import.meta.url);
const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/search.js", import.meta.url);

// What the mod uses of the two modules it imports.
const search = functionsFrom(SEARCH, {}, ["MOST", "parse", "plain", "args", "reason"]);
const host = {
  exec: (cmd, args, opts) => Promise.resolve(sh(args[1], args.slice(3), { cwd: opts?.cwd })),
  shared: () => null, setShared: () => {}, readTextFile: () => null, writeTextFile: () => {},
  search, remote: {},
};
const { find } = functionsFrom(OPS, host, ["find"]);

// A search of a folder, with what is asked for and nothing else.
const ask = (root, o) => find(root, null, { query: "hello", cs: false, word: false, regex: false, ignored: false, include: "", exclude: "", replacing: false, to: "", ...o }, () => false, "test-token");

test("a search finds what is there", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const got = await ask(dir, {});
  assert.equal(got.count, 1);
  assert.equal(got.errors, 0);
  assert.deepEqual(Array.from(got.files, (f) => f.path), ["a.txt"]);
});

test("a search that finds nothing is not an error", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "nothing here\n");
  const got = await ask(dir, {});
  assert.equal(got.count, 0);
  assert.equal(got.error, undefined);
});

test("a search with a pattern ripgrep cannot read says so, and does not look like nothing found", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const got = await ask(dir, { query: "[", regex: true });
  assert.ok(got.error, "the search should have failed");
  assert.equal(got.pattern, true);
});

test("a folder that cannot be read is said, and what was found is still found", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  mkdirSync(join(dir, "locked"));
  writeFileSync(join(dir, "locked", "b.txt"), "hello there too\n");
  chmodSync(join(dir, "locked"), 0o000);
  try {
    const got = await ask(dir, {});
    assert.equal(got.count, 1);
    assert.ok(got.errors > 0, "the folder that could not be read should be said");
  } finally { chmodSync(join(dir, "locked"), 0o755); }
});

test("a search with more matches than are asked for is cut short, and says so", async () => {
  const dir = scratch("search");
  // Five files of five hundred matches each: more than the search asks for.
  for (let f = 0; f < 5; f++) {
    writeFileSync(join(dir, `f${f}.txt`), Array.from({ length: 500 }, (_, i) => `hello ${i}`).join("\n") + "\n");
  }
  const got = await ask(dir, {});
  assert.equal(got.count, 2000);
  assert.equal(got.capped, true);
});
