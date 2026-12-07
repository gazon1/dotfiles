// What Go to File runs: the listing of a project's files, and what is said when a folder of the
// project cannot be read. The shell is run as the app runs it, with ripgrep itself.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

const OPS = new URL("../../dot_config/herdr-app/mods/go-to-file/ops.js", import.meta.url);
const MATCH = new URL("../../dot_config/herdr-app/mods/go-to-file/match.js", import.meta.url);

// What the mod uses of the module it imports.
const match = functionsFrom(MATCH, {}, ["MOST", "read"]);
const host = {
  exec: (cmd, args, opts) => Promise.resolve(sh(args[1], args.slice(3), { cwd: opts?.cwd })),
  shared: () => null, setShared: () => {},
  match,
};
const { list } = functionsFrom(OPS, host, ["list"]);

test("the files of a project are listed", async () => {
  const dir = scratch("goto");
  writeFileSync(join(dir, "a.txt"), "hello\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "b.txt"), "hello\n");
  const got = await list(dir, null, []);
  assert.deepEqual([...got.paths].sort(), ["a.txt", "src/b.txt"]);
  assert.equal(got.cut, false);
});

test("a folder that cannot be read is said, and not silently left out", async () => {
  const dir = scratch("goto");
  writeFileSync(join(dir, "a.txt"), "hello\n");
  mkdirSync(join(dir, "locked"));
  writeFileSync(join(dir, "locked", "b.txt"), "hello\n");
  chmodSync(join(dir, "locked"), 0o000);
  try {
    const got = await list(dir, null, []);
    assert.ok(got.error, "the listing should have failed");
    assert.match(got.error, /Permission denied|Permission/i);
  } finally { chmodSync(join(dir, "locked"), 0o755); }
});
