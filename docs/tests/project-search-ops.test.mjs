// What the Search panel runs: a search that finds something, a search that failed, and a search
// that could not look everywhere. The shell is run as the app runs it, with ripgrep itself.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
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
const { find, stop } = functionsFrom(OPS, host, ["find", "stop"]);

// A search of a folder, with what is asked for and nothing else.
const ask = (root, o) => find(root, null, { query: "hello", cs: false, word: false, regex: false, ignored: false, include: "", exclude: "", replacing: false, to: "", ...o }, () => false, "test-token");

test("a search finds what is there", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const got = await ask(dir, {});
  assert.equal(got.count, 1);
  assert.equal(got.errors, 0);
  assert.equal(got.capped, false, "the search is whole: ripgrep's summary says so");
  assert.deepEqual(Array.from(got.files, (f) => f.path), ["a.txt"]);
});

test("a search is whole, whichever way ripgrep writes its summary", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  // Ripgrep before 16 wrote the summary with the type first, the newer ones with the data
  // first. It is the summary either way: a search that has one is not cut short.
  const fake = scratch("fake");
  writeFileSync(join(fake, "rg"), `#!/bin/sh
printf '%s\\n' '{"type":"match","data":{"path":{"text":"./a.txt"},"lines":{"text":"hello there\\n"},"line_number":1,"submatches":[{"match":{"text":"hello"},"start":0,"end":5}]}}'
printf '%s\\n' '{"type":"summary","data":{"stats":{}}}'
exit 0
`);
  chmodSync(join(fake, "rg"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${fake}:${path}`;
  let got;
  try { got = await ask(dir, {}); } finally { process.env.PATH = path; }
  assert.equal(got.count, 1);
  assert.equal(got.capped, false, "the summary says the answer is whole");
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

test("a folder with a comma in its name is that folder, and not another one", async () => {
  const dir = scratch("search");
  mkdirSync(join(dir, "reports,old"));
  mkdirSync(join(dir, "reportsXold"));
  writeFileSync(join(dir, "reports,old", "a.txt"), "hello there\n");
  writeFileSync(join(dir, "reportsXold", "b.txt"), "hello there too\n");
  // The filter is the name of the folder, with the comma behind a backslash: it is one
  // folder, and not a pattern that lets another folder of another name in.
  const got = await ask(dir, { include: "./reports\\,old" });
  assert.deepEqual(Array.from(got.files, (f) => f.path), ["reports,old/a.txt"]);
});

test("a file that is not UTF-8 is said, and not passed off as everything", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  // A line that is not UTF-8 comes as bytes: there is no text to show, and no place to
  // replace it. The search says that it is not everything that was found.
  writeFileSync(join(dir, "b.bin"), Buffer.from([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0xff, 0x0a]));
  const got = await ask(dir, {});
  assert.equal(got.count, 1, "the match that can be shown is there");
  assert.ok(got.skipped > 0, "the match that could not be shown is counted");
});

test("the files of a search are in a folder of their own, and stopping it takes only that", async () => {
  const home = scratch("tmp");
  const token = "stoptoken";
  // The folder of a search: ours alone, and it goes when the search is stopped.
  const mine = join(home, "herdr-project-search." + token + ".abc123");
  mkdirSync(mine, { mode: 0o700 });
  writeFileSync(join(mine, "pid"), "999999\n");
  // A link in place of another folder of a search: it is not ours, and it is not touched.
  const victim = scratch("victim");
  writeFileSync(join(victim, "keep"), "keep me");
  const other = join(home, "herdr-project-search." + token + ".def456");
  symlinkSync(victim, other);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = home;
  try { await stop(token, null); } finally { process.env.TMPDIR = before; }
  assert.equal(existsSync(mine), false, "the folder of the search is gone");
  assert.equal(existsSync(other), true, "a link is not followed, and not removed");
  assert.equal(readFileSync(join(victim, "keep"), "utf8"), "keep me");
});

test("a search leaves nothing of itself behind", async () => {
  const home = scratch("tmp");
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const before = process.env.TMPDIR;
  process.env.TMPDIR = home;
  try { await ask(dir, {}); } finally { process.env.TMPDIR = before; }
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith("herdr-project-search")), []);
});
