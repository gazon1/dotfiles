// What the Search panel runs: a search that finds something, a search that failed, and a search
// that could not look everywhere. The shell is run as the app runs it, with ripgrep itself.
import test from "node:test";
import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

const OPS = new URL("../../dot_config/herdr-app/mods/project-search/ops.js", import.meta.url);
const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/search.js", import.meta.url);
// The app home: the mod reads the scripts of its operations from it.
const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));

// What the mod uses of the two modules it imports.
const search = functionsFrom(SEARCH, {}, ["MOST", "parse", "plain", "args", "reason"]);
const host = {
  exec: (cmd, args, opts) => Promise.resolve(sh(args[1], args.slice(3), { cwd: opts?.cwd })),
  appHome: () => APP,
  shared: () => null, setShared: () => {}, readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } }, writeTextFile: () => {},
  search, remote: {},
};
const { find, stop } = functionsFrom(OPS, host, ["find", "stop"]);

// A search of a folder, with what is asked for and nothing else.
const ask = (root, o) => find(root, null, { query: "hello", cs: false, word: false, regex: false, ignored: false, include: "", exclude: "", replacing: false, to: "", ...o }, () => false, "test-token");

// The temporary folder is put back the way it was: one that was not set is unset again, and
// not left as the string "undefined" - the next scratch() would then fail.
const restoreTmp = (before) => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; };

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
  try { await stop(token, null); } finally { restoreTmp(before); }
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
  try { await ask(dir, {}); } finally { restoreTmp(before); }
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith("herdr-project-search")), []);
});

// A search that goes on, and is stopped: what it started has to go with it. This search is
// started and not waited for, so the shell has to be able to run in the background.
const running = (script, args, opts = {}) => new Promise((done) => {
  const c = spawn("sh", ["-c", script, "sh", ...args], { encoding: "utf8", ...opts });
  let out = "", err = "";
  c.stdout.on("data", (d) => (out += d));
  c.stderr.on("data", (d) => (err += d));
  c.on("close", (code) => done({ code: code ?? 0, stdout: out, stderr: err }));
});

const live = { exec: (cmd, args, opts) => running(args[1], args.slice(3), { cwd: opts?.cwd }) };
const runner = functionsFrom(OPS, { ...host, ...live }, ["find", "stop"]);

// A process that is still there, and not a leftover of its own.
const alive = (pid) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
    return state !== "Z" && state !== "X";
  } catch { return false; }
};

const waitFor = async (what) => {
  for (let i = 0; i < 200; i++) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("it never happened");
};

// A ripgrep that goes on for a minute, and says what it and its own child are.
const fakeRg = (mark) => {
  const dir = scratch("fake");
  writeFileSync(join(dir, "rg"), `#!/bin/sh
echo $$ > "${mark}/pid"
sleep 60 &
echo $! > "${mark}/child"
wait
`);
  chmodSync(join(dir, "rg"), 0o755);
  return dir;
};

const options = { query: "hello", cs: false, word: false, regex: false, ignored: false, include: "", exclude: "", replacing: false, to: "" };

test("stopping a search ends ripgrep and everything it started", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const mark = scratch("mark");
  const fake = fakeRg(mark);
  const path = process.env.PATH;
  process.env.PATH = `${fake}:${path}`;
  try {
    const search = runner.find(dir, null, options, () => false, "canceltoken");
    await waitFor(() => existsSync(join(mark, "pid")));
    const pid = Number(readFileSync(join(mark, "pid"), "utf8").trim());
    const child = Number(readFileSync(join(mark, "child"), "utf8").trim());
    assert.equal(alive(pid), true, "ripgrep is running");
    await runner.stop("canceltoken", null);
    await search;
    await waitFor(() => !alive(pid));
    assert.equal(alive(pid), false, "ripgrep is gone");
    assert.equal(alive(child), false, "what ripgrep started is gone too");
  } finally { process.env.PATH = path; }
});

test("stopping one search leaves another alone", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const markA = scratch("markA"), markB = scratch("markB");
  const fakeA = fakeRg(markA), fakeB = fakeRg(markB);
  const path = process.env.PATH;
  try {
    process.env.PATH = `${fakeA}:${path}`;
    const one = runner.find(dir, null, options, () => false, "tokenone");
    await waitFor(() => existsSync(join(markA, "pid")));
    const pidA = Number(readFileSync(join(markA, "pid"), "utf8").trim());
    process.env.PATH = `${fakeB}:${path}`;
    const two = runner.find(dir, null, options, () => false, "tokentwo");
    await waitFor(() => existsSync(join(markB, "pid")));
    const pidB = Number(readFileSync(join(markB, "pid"), "utf8").trim());
    await runner.stop("tokenone", null);
    await one;
    await waitFor(() => !alive(pidA));
    assert.equal(alive(pidA), false, "the search that was stopped is gone");
    assert.equal(alive(pidB), true, "the other search is still at work");
    await runner.stop("tokentwo", null);
    await two;
  } finally { process.env.PATH = path; }
});

test("a search that is stopped before it writes its number does not begin", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const mark = scratch("mark");
  const fake = fakeRg(mark);
  // The search is late to start: the window between the folder of the search and the number
  // of its group is wide open, and the stop lands in it.
  const setsid = execSync("command -v setsid").toString().trim();
  writeFileSync(join(fake, "setsid"), `#!/bin/sh
sleep 0.3
exec ${setsid} "$@"
`);
  chmodSync(join(fake, "setsid"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${fake}:${path}`;
  try {
    const search = runner.find(dir, null, options, () => false, "lateone");
    await runner.stop("lateone", null);
    await search;
    assert.equal(existsSync(join(mark, "pid")), false, "ripgrep never began");
  } finally { process.env.PATH = path; }
});

test("a search that is stopped at once leaves nothing running", async () => {
  const dir = scratch("search");
  writeFileSync(join(dir, "a.txt"), "hello there\n");
  const path = process.env.PATH;
  try {
    // The stop comes right after the search starts, without waiting for anything: the search
    // may not have made its folder yet, and may not have written its number. It is stopped
    // all the same. It is done again and again, to catch the race.
    for (let i = 0; i < 20; i++) {
      const mark = scratch("mark");
      const fake = fakeRg(mark);
      process.env.PATH = `${fake}:${path}`;
      const search = runner.find(dir, null, options, () => false, `race${i}`);
      await runner.stop(`race${i}`, null);
      await search;
      if (existsSync(join(mark, "pid"))) {
        const pid = Number(readFileSync(join(mark, "pid"), "utf8").trim());
        const child = Number(readFileSync(join(mark, "child"), "utf8").trim());
        assert.equal(alive(pid), false, "ripgrep is gone");
        assert.equal(alive(child), false, "what ripgrep started is gone too");
      }
    }
  } finally { process.env.PATH = path; }
});
