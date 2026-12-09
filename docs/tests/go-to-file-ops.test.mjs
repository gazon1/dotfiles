// What Go to File runs: the listing of a project's files, and what is said when a folder of the
// project cannot be read. The shell is run as the app runs it, with ripgrep itself.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

const OPS = new URL("../../dot_config/herdr-app/mods/go-to-file/ops.js", import.meta.url);
const MATCH = new URL("../../dot_config/herdr-app/mods/go-to-file/match.js", import.meta.url);
// The app home: the mod reads the scripts of its operations from it.
const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));

// What the mod uses of the module it imports.
const match = functionsFrom(MATCH, {}, ["MOST", "read"]);
// The scripts the mod ran, so that a test can run one of them with its own arguments.
let ran = [];
const host = {
  exec: (cmd, args, opts) => {
    ran.push(args);
    return Promise.resolve(sh(args[1], args.slice(3), { cwd: opts?.cwd }));
  },
  appHome: () => APP,
  shared: () => null, setShared: () => {}, readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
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

test("a name with a line break in it is one name", async () => {
  const dir = scratch("goto");
  // A name may hold a line break: it is one name, and it is found and opened as one.
  writeFileSync(join(dir, "a file\nwith a break.txt"), "hello\n");
  const got = await list(dir, null, []);
  assert.deepEqual([...got.paths], ["a file\nwith a break.txt"]);
  assert.equal(got.cut, false);
});

test("the files listed are the first ones by name, not the first ones found", async () => {
  const dir = scratch("goto");
  // The files are found in the order of the disk, which is not the order of their names. The
  // list is sorted before it is cut short: what is left is the first names, not the first
  // files that were found.
  const fake = scratch("fake");
  writeFileSync(join(fake, "rg"), `#!/bin/sh
printf '%s\\0' ./d.txt ./c.txt ./b.txt ./a.txt
`);
  chmodSync(join(fake, "rg"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${fake}:${path}`;
  let got;
  try { got = await list(dir, null, []); } finally { process.env.PATH = path; }
  assert.deepEqual([...got.paths], ["a.txt", "b.txt", "c.txt", "d.txt"]);

  // And the same with more files than are asked for: the first ones by name are the ones that
  // are kept.
  const script = ran.at(-1)[1];
  writeFileSync(join(fake, "rg"), `#!/bin/sh
printf '%s\\0' ./d.txt ./c.txt ./b.txt ./a.txt
`);
  const cut = sh(script, ["2", "1000000"], { cwd: dir, env: { ...process.env, PATH: `${fake}:${path}` } });
  assert.equal(cut.code, 0);
  const listed = match.read(cut.stdout, dir);
  assert.deepEqual([...listed.paths], ["a.txt", "b.txt"]);
});
