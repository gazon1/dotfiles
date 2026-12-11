// The files of the sessions of Command Code: the helper that reads them, and
// the reader that keeps what was read.
//
// The helper is a Python program, and the tests run it: what it says about
// the lines of a file is what the reader makes of them.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { head, read, scan, transcript } from "../../dot_config/herdr-app/mods/over9k-prompts/reader.js";
import { records } from "../../dot_config/herdr-app/mods/over9k-prompts/commandcode.js";
import { scratch } from "./shell.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const helper = join(root, "dot_config", "herdr-app", "mods", "over9k-prompts", "session.py");

// The helper needs python3. Without it, the tests of it are not run.
const python = spawnSync("python3", ["--version"]).status === 0;
const skip = python ? false : "no python3";

// The cache of the tree of the sessions is kept in a file of its own, so that
// the tests do not write in the cache of the person who runs them.
let cacheEnv = { HERDR_SESSION_CACHE: join(tmpdir(), "herdr-timeline-test-cache.json") };

// The exec of Herdr, and the helper under it.
const run = async (cmd, args) => {
  // The bound of the buffer is the bound of a record: a record that is read
  // as one line is said by the helper in one piece.
  const done = spawnSync(cmd, args, { encoding: "utf8", env: { ...process.env, ...cacheEnv }, maxBuffer: 64 * 1024 * 1024 });
  return { code: done.status ?? 0, stdout: done.stdout ?? "", stderr: done.stderr ?? "" };
};

// The identity of a file: the device and the inode of it. A file that was
// replaced is another file, and its size says nothing about that.
const identity = path => {
  const st = statSync(path);
  return `${st.dev}:${st.ino}`;
};

// A record of a session, and the text of it.
const record = text => JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
// The first line of the file of a session: it says that the file is one.
const sessionRecord = (id = "s", cwd = "/home/a/project") =>
  JSON.stringify({ type: "session", id, version: 3, timestamp: "2026-01-02T12:00:00.000Z", cwd }) + "\n";
// The text of a record, or of the first of them.
const text = recs => {
  const one = Array.isArray(recs) ? recs[0] : recs;
  return one?.message?.content?.[0]?.text ?? null;
};

// The read of a file, as the panel does it: the window grows only when the
// last record of the file is cut off by it, and a record that is bigger than
// the bound of a read is read as one line.
const readPanel = async (path, state, size, id) => {
  let plan = state.plan({ size, identity: id });
  for (let tries = 0; ; tries++) {
    const got = await read(run, helper, dirname(path), path, plan.from, id);
    assert.ok(got, "the file is read");
    assert.notEqual(got.replaced, true, "the file is the one that was chosen");
    let res = state.accept(plan, got);
    if (got.state === "none" && !got.first) {
      // The record is bigger than the bound of a read: it is read as one
      // line, with the bound of a record.
      const line = await read(run, helper, dirname(path), path, plan.from, id, "line");
      assert.ok(line, "the record is read");
      if (line.error) throw new Error(line.error);
      // The record is not whole yet: the file ends in the middle of it, and
      // it is read again when it is whole.
      if (line.state === "none") break;
      res = state.accept(plan, line);
    }
    if (res.truncated) {
      // The last record of the file is bigger than the window: the window is
      // doubled, and the file is read again from a wider place.
      const wider = state.grow(size);
      if (!wider) break;
      plan = wider;
      continue;
    }
    if (res.hasMore) {
      // There is more of the file to read: the rest of it is read by the
      // reads that follow.
      plan = state.plan({ size, identity: id });
      continue;
    }
    break;
  }
  return state.records;
};

test("the bytes of a file are read, and the place of the last whole line is said", { skip }, async t => {
  const dir = scratch("timeline-read");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const raw = record("one") + record("two");
  writeFileSync(path, raw);
  const got = await read(run, helper, dirname(path), path, 0, identity(path));
  // The whole lines of the file are read, and the place of the next read is
  // said with them.
  assert.equal(got.state, "whole");
  assert.equal(got.first, false);
  assert.equal(got.text, raw);
  assert.equal(got.end, raw.length);
});

test("a read that starts in the middle of a line leaves that line out", { skip }, async t => {
  const dir = scratch("timeline-middle");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const raw = record("one") + record("two");
  writeFileSync(path, raw);
  // The read starts in the middle of the first line: that line is half a
  // line, and half a line is not a record.
  const got = await read(run, helper, dirname(path), path, 5, identity(path));
  assert.equal(got.first, true);
  // The line is not whole, and it is left out.
  assert.equal(got.text, record("two"));
  assert.equal(got.end, raw.length);
});

test("a range that holds no whole line says so", { skip }, async t => {
  const dir = scratch("timeline-none");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The file ends in the middle of a line: the range holds no whole line.
  writeFileSync(path, record("one").slice(0, 20));
  const got = await read(run, helper, dirname(path), path, 0, identity(path));
  assert.equal(got.state, "none");
  assert.equal(got.text, "");
  assert.equal(got.end, 0);
});

test("a file that was replaced is not read at all", { skip }, async t => {
  const dir = scratch("timeline-replaced");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const other = join(dir, "other.jsonl");
  writeFileSync(path, record("one"));
  // The identity of the file that was found when the sessions were scanned.
  const found = identity(path);
  // Another file is at the place of the one that was found: the bytes of it
  // are not read, and the helper says so.
  writeFileSync(other, record("another file"));
  renameSync(other, path);
  const got = await read(run, helper, dirname(path), path, 0, found);
  // The read is refused: another file is at the place of the one that was
  // chosen.
  assert.equal(got.replaced, true);
  // The file that is there now is read with its own identity.
  const again = await read(run, helper, dirname(path), path, 0, identity(path));
  assert.equal(again.replaced, undefined);
  assert.equal(text(records([again.text])), "another file");
});

test("a file that was deleted and written again is another file", { skip }, async t => {
  const dir = scratch("timeline-recreated");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, record("one"));
  const found = identity(path);
  const other = join(dir, "other.jsonl");
  writeFileSync(other, record("another file"));
  rmSync(path);
  renameSync(other, path);
  // The path is the same, and the file at it is another one: the identity of
  // the file says it, and not its name.
  const got = await read(run, helper, dirname(path), path, 0, found);
  assert.equal(got.replaced, true);
});

test("a file that was deleted is not read", { skip }, async t => {
  const dir = scratch("timeline-deleted");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, record("one"));
  const found = identity(path);
  rmSync(path);
  const got = await read(run, helper, dirname(path), path, 0, found);
  // The file is not there: the read fails, and it is not a read of another
  // file either. What went wrong is said, and the kind of it is said with it.
  assert.equal(got.replaced, undefined);
  assert.equal(got.kind, "missing");
  assert.ok(got.error, "the helper says what went wrong");
});

test("a file that may not be read is said, and not taken for an empty file", { skip }, async t => {
  const dir = scratch("timeline-denied");
  const path = join(dir, "session.jsonl");
  writeFileSync(path, record("one"));
  const found = identity(path);
  chmodSync(path, 0o000);
  t.after(() => chmodSync(path, 0o600));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const got = await read(run, helper, dirname(path), path, 0, found);
  // The file could not be read: it is not an empty file.
  assert.equal(got.kind, "denied");
  assert.ok(got.error);
});

test("a place of the read that is not a place is refused", { skip }, async t => {
  const dir = scratch("timeline-offset");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, record("one"));
  // A place before the beginning of the file is not a place of it.
  const negative = await read(run, helper, dirname(path), path, -1, identity(path));
  assert.ok(negative.error, "the helper refuses the place");
  // A place past the end of the file is not a place of it either: the file
  // was written from its beginning, and it is read again.
  const beyond = await read(run, helper, dirname(path), path, 100000, identity(path));
  assert.equal(beyond.short, true);
});

test("a record that is bigger than the window is read whole, and not from the middle of it", { skip }, async t => {
  const dir = scratch("timeline-big");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The record is bigger than the window of the first read, and the file ends
  // in the middle of it: the first window holds no whole line at all.
  const whole = record("x".repeat(4000));
  writeFileSync(path, whole.slice(0, 3000));
  const state = transcript(500, records);
  const recs = await readPanel(path, state, 3000, identity(path));
  // The record is not read yet: it is not whole.
  assert.equal(recs.length, 0);
  // The window grew until the record was whole, and the record is read from its
  // beginning: the text of it is whole.
  assert.ok(state.window >= 3000, "the window grew");
  // The file is written to: the record is whole now.
  appendFileSync(path, whole.slice(3000) + "\n");
  const size = statSync(path).size;
  const again = await readPanel(path, state, size, identity(path));
  assert.equal(again.length, 1);
  assert.equal(text(again), "x".repeat(4000));
});

test("a record that is written in parts is not lost, and not read from the middle of it", { skip }, async t => {
  const dir = scratch("timeline-parts");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const whole = record("y".repeat(2000));
  writeFileSync(path, whole.slice(0, 500));
  const state = transcript(400, records);
  // The file is written to in parts, and the panel reads it after every part.
  for (let part = 500; part < whole.length; part += 500) {
    appendFileSync(path, whole.slice(part, part + 500));
    const size = statSync(path).size;
    await readPanel(path, state, size, identity(path));
  }
  appendFileSync(path, "\n");
  const size = statSync(path).size;
  const recs = await readPanel(path, state, size, identity(path));
  // The record is whole, and it is read from its beginning.
  assert.equal(recs.length, 1);
  assert.equal(text(recs), "y".repeat(2000));
});

test("a record that is written in parts is not lost when it is bigger than the window", { skip }, async t => {
  const dir = scratch("timeline-parts-big");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const whole = record("z".repeat(6000));
  writeFileSync(path, whole.slice(0, 1000));
  const state = transcript(500, records);
  // The file is written to in parts, and the panel reads it after every part.
  for (let part = 1000; part < whole.length; part += 1000) {
    appendFileSync(path, whole.slice(part, part + 1000));
    const size = statSync(path).size;
    await readPanel(path, state, size, identity(path));
  }
  appendFileSync(path, "\n");
  const size = statSync(path).size;
  const recs = await readPanel(path, state, size, identity(path));
  // The record is whole, and it is read from its beginning.
  assert.equal(recs.length, 1);
  assert.equal(text(recs), "z".repeat(6000));
});

test("a character that is cut in two is not broken", { skip }, async t => {
  const dir = scratch("timeline-utf8");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The text of the record is in a language that is not written in one byte.
  const body = "привет, мир".repeat(100);
  const whole = record(body);
  writeFileSync(path, whole);
  // The read starts in the middle of a character: the character is not broken,
  // and the line that holds it is left out.
  const second = record("второй");
  writeFileSync(path, whole + second);
  const got = await read(run, helper, dirname(path), path, 60, identity(path));
  assert.equal(got.first, true);
  // The line that was cut off is left out, and the line that is whole is read
  // as it is: not one character of it is broken.
  assert.equal(got.text, second);
  assert.equal(text(records([got.text])), "второй");
  assert.ok(!got.text.includes("\ufffd"), "no character is broken");
});

test("bytes that are not text are said, and do not hold back the lines after them", { skip }, async t => {
  const dir = scratch("timeline-damaged");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from(record("after"))]));
  const got = await read(run, helper, dirname(path), path, 0, identity(path));
  // The line was read, and the panel is told that something was not text.
  assert.equal(got.damaged, true);
  const recs = records(got.text.split("\n"));
  assert.equal(recs.length, 1);
  assert.equal(text(recs), "after");
});

test("what was written after the last read is read by the next read", { skip }, async t => {
  const dir = scratch("timeline-next");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, record("one"));
  const state = transcript(500000, records);
  let plan = state.plan({ size: statSync(path).size, identity: identity(path) });
  let got = await read(run, helper, dirname(path), path, plan.from, identity(path));
  state.accept(plan, got);
  // The file is written to.
  appendFileSync(path, record("two"));
  const size = statSync(path).size;
  plan = state.plan({ size, identity: identity(path) });
  got = await read(run, helper, dirname(path), path, plan.from, identity(path));
  state.accept(plan, got);
  // The record that was written is read, and the one that was read before it
  // is not read again.
  const recs = state.records;
  assert.equal(recs.length, 2);
  assert.equal(text(recs[0]), "one");
  assert.equal(text(recs[1]), "two");
});

test("the files of the sessions are found, and the sidecars are not", { skip }, async t => {
  const dir = scratch("timeline-scan");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  writeFileSync(join(base, "one.jsonl"), sessionRecord("one"));
  writeFileSync(join(base, "one.checkpoints.jsonl"), sessionRecord("one"));
  writeFileSync(join(base, "one.prompts.jsonl"), sessionRecord("one"));
  writeFileSync(join(base, "two.jsonl"), sessionRecord("two"));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  // The sidecar files are not sessions.
  assert.deepEqual(res.files.map(f => f.path.split("/").pop()).sort(), ["one.jsonl", "two.jsonl"]);
  // The identity of a file is the device and the inode of it.
  assert.equal(res.files[0].file ?? `${res.files[0].dev}:${res.files[0].ino}`, identity(res.files[0].path));
  // The first line of a file is read for the ones that were looked at.
  assert.ok(res.files.every(f => typeof f.head === "string"));
  // The list is whole: the sessions that were wanted were found.
  assert.equal(res.truncated, false);
});

test("a file that is not a session is not a session, whatever its name is", { skip }, async t => {
  const dir = scratch("timeline-notsession");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  // The file is in the projects directory, and it says nothing about a
  // session.
  writeFileSync(join(base, "notes.jsonl"), "just a note\n");
  // The first line of it is not read as a header of a session.
  writeFileSync(join(base, "empty.jsonl"), "");
  writeFileSync(join(base, "real.jsonl"), sessionRecord("real"));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  // The files that say nothing about a session are not sessions, and they are
  // not in the list of them.
  assert.deepEqual(res.files.map(f => f.path.split("/").pop()), ["real.jsonl"]);
  assert.equal(res.sessions, 1);
});

test("the scan stops when the sessions that are wanted are found", { skip }, async t => {
  const dir = scratch("timeline-wanted");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  for (let i = 0; i < 40; i++) writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  // The newest twentyfive sessions are found, and the files that are older
  // are not looked at.
  assert.equal(res.files.length, 25);
  assert.equal(res.truncated, false);
});

test("a list that is not whole is said, and not shown as a whole one", { skip }, async t => {
  const dir = scratch("timeline-truncated");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  // The bound of the files that are looked at is reached before the sessions
  // that are wanted are found: the list is not whole, and it is said.
  for (let i = 0; i < 5; i++) writeFileSync(join(base, `n${i}.jsonl`), "not a session\n");
  const res = await scan(run, helper, join(dir, "projects"), 25, 2, "session");
  assert.equal(res.files.length, 0);
  assert.equal(res.truncated, true);
});

test("a symbolic link is not a session file", { skip }, async t => {
  const dir = scratch("timeline-link");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  writeFileSync(join(base, "real.jsonl"), sessionRecord("one"));
  // The link points at a file outside of the projects directory: it is not a
  // session of it.
  symlinkSync(join(dir, "outside.jsonl"), join(base, "link.jsonl"));
  writeFileSync(join(dir, "outside.jsonl"), sessionRecord("outside"));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  assert.deepEqual(res.files.map(f => f.path.split("/").pop()), ["real.jsonl"]);
});

test("a hidden directory is not walked, and not a directory of the sessions", { skip }, async t => {
  const dir = scratch("timeline-hidden");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", ".cache"), { recursive: true });
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  writeFileSync(join(dir, "projects", ".cache", "hidden.jsonl"), sessionRecord("hidden"));
  writeFileSync(join(dir, "projects", "a", "real.jsonl"), sessionRecord("real"));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  // The walk does not go into a hidden directory: the time of the walk is
  // not spent there, and what is in it is not a session of the projects.
  assert.deepEqual(res.files.map(f => f.path.split("/").pop()), ["real.jsonl"]);
});

test("a directory that is not there is an empty list of sessions", { skip }, async t => {
  const dir = scratch("timeline-noroot");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // There are no sessions before the first one is written: the directory is
  // not there, and that is not a mistake.
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  assert.deepEqual(res.files, []);
  assert.equal(res.truncated, false);
});

test("a directory that may not be read is not an empty list of sessions", { skip }, async t => {
  const dir = scratch("timeline-norootdenied");
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  t.after(() => {
    chmodSync(projects, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  chmodSync(projects, 0o000);
  // The directory could not be walked: the walk failed, and the list of the
  // sessions is not said to be empty.
  await assert.rejects(() => scan(run, helper, projects, 25, 2000, "session"), /could not be read/);
});

test("a directory whose parent may not be read is not an empty list of sessions", { skip }, async t => {
  const dir = scratch("timeline-parentdenied");
  const projects = join(dir, "projects");
  mkdirSync(join(projects, "a"), { recursive: true });
  writeFileSync(join(projects, "a", "one.jsonl"), sessionRecord("one"));
  t.after(() => {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  // The parent of the projects may not be read: the directory of the sessions
  // cannot even be looked at, and that is not an empty list of sessions.
  chmodSync(dir, 0o000);
  await assert.rejects(() => scan(run, helper, projects, 25, 2000, "session"), /could not be read/);
});

test("a directory inside that may not be read is not an empty list of sessions", { skip }, async t => {
  const dir = scratch("timeline-nesteddenied");
  const projects = join(dir, "projects");
  const inside = join(projects, "a");
  mkdirSync(inside, { recursive: true });
  writeFileSync(join(inside, "one.jsonl"), sessionRecord("one"));
  t.after(() => {
    chmodSync(inside, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  chmodSync(inside, 0o000);
  // The walk failed in the middle of it: what was found before is not said
  // to be the whole of the sessions.
  await assert.rejects(() => scan(run, helper, projects, 25, 2000, "session"), /could not be read/);
});

test("a walk that fails after it found files is not a list of the sessions", { skip }, async t => {
  const dir = scratch("timeline-halfwalk");
  const projects = join(dir, "projects");
  const good = join(projects, "a");
  const bad = join(projects, "b");
  mkdirSync(good, { recursive: true });
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(good, "one.jsonl"), sessionRecord("one"));
  t.after(() => {
    chmodSync(bad, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  chmodSync(bad, 0o000);
  // The walk failed after it had found a file: what was found is not said to
  // be the whole of the sessions.
  await assert.rejects(() => scan(run, helper, projects, 25, 2000, "session"), /could not be read/);
});

test("a file that grew a lot is read in pieces, and the whole of it is read", { skip }, async t => {
  const dir = scratch("timeline-chunks");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const raw = record("one") + record("two") + record("three");
  writeFileSync(path, raw);
  // The read of the helper is bounded: it reads a piece of the file and says
  // that there is more of it to read.
  const bounded = async (cmd, args) => {
    const done = spawnSync(cmd, args, { encoding: "utf8", env: { ...process.env, HERDR_SESSION_MAX_READ: "100" } });
    return { code: done.status ?? 0, stdout: done.stdout ?? "", stderr: done.stderr ?? "" };
  };
  const id = identity(path);
  let from = 0;
  let text = "";
  let pieces = 0;
  for (;;) {
    const got = await read(bounded, helper, dirname(path), path, from, id);
    assert.ok(got, "the piece is read");
    assert.notEqual(got.replaced, true, "the file is the one that was chosen");
    text += got.text ?? "";
    pieces += 1;
    if (!got.more) break;
    // The read moves on, and the next piece starts where the last one ended.
    assert.ok(got.end > from, "the read moves on");
    from = got.end;
    assert.ok(pieces < 10, "the file is read in a few pieces");
  }
  // The whole of the file was read, in pieces, and not one byte of it twice.
  assert.equal(text, raw);
  assert.ok(pieces > 1, "the file was read in pieces");
});

test("a path with a tab in its name is not mistaken for another path", { skip }, async t => {
  const dir = scratch("timeline-tab");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "a"), { recursive: true });
  const base = join(dir, "projects", "a");
  const odd = join(base, "a\tb.jsonl");
  writeFileSync(odd, sessionRecord("odd"));
  writeFileSync(join(base, "plain.jsonl"), sessionRecord("plain"));
  const res = await scan(run, helper, join(dir, "projects"), 25, 2000, "session");
  // The path is said as it is: the tab in it does not split it.
  assert.deepEqual(res.files.map(f => f.path).sort(), [join(base, "a\tb.jsonl"), join(base, "plain.jsonl")].sort());
});

test("the header of a file is read, and what went wrong is said", { skip }, async t => {
  const dir = scratch("timeline-head");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, '{"type":"session","id":"x","cwd":"/home/a/project"}' + "\n");
  const got = await head(run, helper, dirname(path), path);
  assert.equal(got.error, null);
  assert.equal(got.head, '{"type":"session","id":"x","cwd":"/home/a/project"}');
  assert.equal(got.headState, "ok");
  // A file that is not there: the header is not read, and the helper says what
  // went wrong.
  const gone = await head(run, helper, dir, join(dir, "gone.jsonl"));
  assert.equal(gone.head, null);
  assert.equal(gone.kind, "missing");
  assert.ok(gone.error, "the helper says what went wrong");
});

test("the header of a file that was replaced is not read at all", { skip }, async t => {
  const dir = scratch("timeline-headreplaced");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const other = join(dir, "other.jsonl");
  writeFileSync(path, record("one"));
  const found = identity(path);
  writeFileSync(other, record("another file"));
  renameSync(other, path);
  // The identity of the file is checked in the same operation that reads the
  // header of it.
  const got = await head(run, helper, dirname(path), path, found);
  assert.equal(got.replaced, true);
  // The header of the file that is there now is read.
  const again = await head(run, helper, dirname(path), path, identity(path));
  assert.equal(again.headState, "ok");
});

test("a first line that is too long to be a header is not a header", { skip }, async t => {
  const dir = scratch("timeline-longhead");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The file holds one line, and it is longer than the header of a session.
  writeFileSync(path, "x".repeat((1 << 20) + 10));
  const got = await head(run, helper, dirname(path), path);
  assert.equal(got.head, null);
  assert.equal(got.headState, "long");
  assert.ok(got.headError, "the helper says what went wrong");
});

test("the cost of the scan is said, and the headers of the files are read until the sessions that are wanted are found", { skip }, async t => {
  const dir = scratch("timeline-cost");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A tree with many directories, and a session in each of them.
  for (let i = 0; i < 40; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  const res = await scan(run, helper, projects, 25, 2000, "session");
  // What the walk cost is said: how many directories of the tree were
  // visited, and how many files of them looked like a candidate.
  assert.equal(res.walked, 41);
  assert.equal(res.listed, 41);
  assert.equal(res.reused, 0);
  assert.equal(res.candidates, 40);
  // The sessions that were wanted are found, and the files that are older are
  // not read at all.
  assert.equal(res.sessions, 25);
  assert.equal(res.files.length, 25);
  assert.equal(res.truncated, false);
});

test("the tree of the sessions is not listed again at every poll", { skip }, async t => {
  const dir = scratch("timeline-cache");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A tree with many directories: the walk of it is worth a cache.
  for (let i = 0; i < 120; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  // The tree is walked, and the directories of it are listed.
  assert.equal(first.walked, 121);
  assert.equal(first.listed, 121);
  assert.equal(first.reused, 0);
  const second = await scan(run, helper, projects, 25, 2000, "session");
  // The tree is walked again, but the directories of it that did not change
  // are not listed again: the cost of the poll does not grow with the tree.
  assert.equal(second.walked, 121);
  assert.equal(second.listed, 0);
  assert.equal(second.reused, 121);
  assert.equal(second.sessions, 25);
});

test("a file that is added or taken away is found at the poll that follows", { skip }, async t => {
  const dir = scratch("timeline-change");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  for (let i = 0; i < 120; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  await scan(run, helper, projects, 25, 2000, "session");
  // A file is added: the directory around it changed, and it is listed
  // again.
  writeFileSync(join(projects, "p0", "new.jsonl"), sessionRecord("new"));
  const added = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(added.sessions, 25);
  assert.equal(added.candidates, 121, "the file that was added is a candidate");
  assert.equal(added.listed, 1, "the directory that changed is listed again");
  // A file is taken away: it is not a session of the directory any more.
  rmSync(join(projects, "p0", "s0.jsonl"));
  const gone = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(gone.sessions, 25);
  assert.equal(gone.candidates, 120, "the file that was taken away is not a candidate");
  assert.ok(!gone.files.some(f => f.path.endsWith("s0.jsonl")), "the file that is gone is not a session");
});

test("a file of the sessions that could not be read is said, and the list is not whole", { skip }, async t => {
  const dir = scratch("timeline-unreadable");
  const projects = join(dir, "projects");
  mkdirSync(join(projects, "a"), { recursive: true });
  writeFileSync(join(projects, "a", "one.jsonl"), sessionRecord("one"));
  const denied = join(projects, "a", "denied.jsonl");
  writeFileSync(denied, sessionRecord("denied"));
  t.after(() => {
    chmodSync(denied, 0o644);
    rmSync(dir, { recursive: true, force: true });
  });
  chmodSync(denied, 0o000);
  const res = await scan(run, helper, projects, 25, 2000, "session");
  // The header of the file could not be read: what the file is, is not known,
  // and the list of the sessions is not whole because of it.
  assert.equal(res.unreadable, 1);
  assert.equal(res.sessions, 1);
  assert.deepEqual(res.files.map(f => f.path.split("/").pop()), ["one.jsonl"]);
});

test("a session that was written to is the newest one, even when the directory around it did not change", { skip }, async t => {
  const dir = scratch("timeline-fresh");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A tree with many directories: the walk of it is worth a cache, and the
  // files of it are not listed again.
  for (let i = 0; i < 120; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.listed, 121, "the tree is listed the first time");
  // The oldest session of the tree is written to: the directory around it
  // does not change, and the file itself is newer than every other one.
  const old = join(projects, "p0", "s0.jsonl");
  appendFileSync(old, record("a new record"));
  const second = await scan(run, helper, projects, 25, 2000, "session");
  // The directory was not listed again, and the time of the file was read
  // again: the session that was written to is the newest one.
  assert.equal(second.listed, 0, "the directory that did not change is not listed again");
  assert.equal(second.files[0].path, old, "the session that was written to is the newest one");
});

test("the walk of the tree is bounded, and it goes on at the poll that follows", { skip }, async t => {
  const dir = scratch("timeline-budget");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  for (let i = 0; i < 40; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  // The budget of the walk is five directories: the tree is walked in pieces.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_DIR_BUDGET: "5" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  // One poll does not walk the whole tree: the work of it is bounded.
  assert.equal(first.walked, 5, "the walk of one poll is bounded");
  assert.equal(first.candidates, 4, "only the directories that were visited are known");
  assert.equal(first.incomplete, true, "the list is not whole while the walk is not done");
  assert.equal(first.truncated, true, "the list is said to be not whole");
  // The walk goes on where it stopped: the next poll sees more of the tree.
  const second = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(second.walked, 5, "the walk of one poll is bounded");
  assert.equal(second.candidates, 9, "the walk goes on where it stopped");
  assert.equal(second.incomplete, true, "the list is not whole while the walk is not done");
  // The walk of the whole tree takes as many polls as it takes, and the list
  // is whole only when it is done.
  let last = second;
  for (let i = 0; i < 20 && last.incomplete; i++) last = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(last.incomplete, false, "the list is whole when the walk is done");
  assert.equal(last.candidates, 40, "the whole tree is walked");
  assert.equal(last.sessions, 25, "the sessions that are wanted are found");
});

test("a directory that is taken away is let go, and the scan is not a mistake", { skip }, async t => {
  const dir = scratch("timeline-gonedir");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  for (let i = 0; i < 120; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  // The budget of the walk is small: the walk of the tree stops in the
  // middle of it, and the place where it stopped is kept.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_DIR_BUDGET: "5" };
  t.after(() => { cacheEnv = before; });
  await scan(run, helper, projects, 25, 2000, "session");
  // The directories are taken away: they are in the cache of the tree, and
  // the walk of the tree comes to them again.
  for (let i = 0; i < 120; i++) rmSync(join(projects, `p${i}`), { recursive: true, force: true });
  const res = await scan(run, helper, projects, 25, 2000, "session");
  // The directories that are not there any more are not a mistake: they are
  // let go, and the scan says that there are no sessions.
  assert.equal(res.sessions, 0);
  assert.equal(res.candidates, 0, "the directories that are gone are not candidates");
});

test("the walk of the tree begins again when it is done", { skip }, async t => {
  const dir = scratch("timeline-restart");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  for (let i = 0; i < 40; i++) {
    const base = join(projects, `p${i}`);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_DIR_BUDGET: "5" };
  t.after(() => { cacheEnv = before; });
  // The walk of the tree takes as many polls as it takes.
  let res = await scan(run, helper, projects, 25, 2000, "session");
  for (let i = 0; i < 20 && res.incomplete; i++) res = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(res.incomplete, false, "the walk of the tree is done");
  // A file is added to the tree: the walk of the tree begins again, and the
  // file is found by the polls that follow.
  writeFileSync(join(projects, "p0", "new.jsonl"), sessionRecord("new"));
  let found = res;
  for (let i = 0; i < 20 && found.candidates < 41; i++) found = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(found.candidates, 41, "the walk of the tree begins again, and the file is found");
});

test("a record that is bigger than the bound of a read is read whole", { skip }, async t => {
  const dir = scratch("timeline-longrecord");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The bound of a read is small, and the record is bigger than it: the
  // record is read as one line, with the bound of a record.
  const before = cacheEnv;
  cacheEnv = { ...cacheEnv, HERDR_SESSION_MAX_READ: "1000", HERDR_SESSION_MAX_RECORD: String(1 << 20) };
  t.after(() => { cacheEnv = before; });
  const body = "w".repeat(5000);
  writeFileSync(path, record(body));
  const state = transcript(500, records);
  const recs = await readPanel(path, state, statSync(path).size, identity(path));
  // The record is whole, and it is read from its beginning.
  assert.equal(recs.length, 1);
  assert.equal(text(recs), body);
});

test("a record that is read from the middle of it is read whole", { skip }, async t => {
  const dir = scratch("timeline-linestart");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const raw = record("one") + record("two");
  writeFileSync(path, raw);
  // The place of the read is in the middle of the first record: the
  // beginning of it is looked for, and the record is read whole.
  const got = await read(run, helper, dirname(path), path, 5, identity(path), "line");
  assert.equal(got.state, "tail");
  assert.equal(got.text, record("one"));
  assert.equal(got.end, record("one").length);
});

test("a record that is bigger than the bound of a read is read whole at the end of a file", { skip }, async t => {
  const dir = scratch("timeline-longlast");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const before = cacheEnv;
  cacheEnv = { ...cacheEnv, HERDR_SESSION_MAX_READ: "1000", HERDR_SESSION_MAX_RECORD: String(1 << 20) };
  t.after(() => { cacheEnv = before; });
  // The big record is the last one of the file: the window of the read does
  // not hold it, and the records before it are kept all the same.
  const body = "z".repeat(5000);
  writeFileSync(path, record("small") + record(body));
  const state = transcript(500, records);
  const recs = await readPanel(path, state, statSync(path).size, identity(path));
  assert.equal(recs.length, 2, "the record before the big one is kept");
  assert.equal(text(recs[0]), "small");
  assert.equal(text(recs[1]), body, "the big record is whole");
});

test("a record that is bigger than four megabytes is read whole", { skip }, async t => {
  const dir = scratch("timeline-hugerecord");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  // The bound of a read is four megabytes, and the record is bigger than it:
  // the record is read as one line, with the bound of a record.
  const body = "h".repeat(4 * 1024 * 1024 + 100);
  writeFileSync(path, record(body));
  const state = transcript(500000, records);
  const recs = await readPanel(path, state, statSync(path).size, identity(path));
  assert.equal(recs.length, 1, "the record is read");
  assert.equal(text(recs), body, "the record is whole");
});

test("a record that is bigger than the bound of a record is not read, and the bound is said", { skip }, async t => {
  const dir = scratch("timeline-toolong");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const before = cacheEnv;
  // The bound of a record is small, and the record is bigger than it.
  cacheEnv = { ...cacheEnv, HERDR_SESSION_MAX_READ: "1000", HERDR_SESSION_MAX_RECORD: "1000" };
  t.after(() => { cacheEnv = before; });
  writeFileSync(path, record("v".repeat(5000)));
  const state = transcript(500, records);
  await assert.rejects(() => readPanel(path, state, statSync(path).size, identity(path)), /bigger than 1000 bytes/);
});

test("the file of the session that is open is looked at, even when the directory of the sessions is gone", { skip }, async t => {
  const dir = scratch("timeline-gone-root");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  const path = join(projects, "session.jsonl");
  writeFileSync(path, sessionRecord("one"));
  // The whole directory of the sessions is gone.
  rmSync(projects, { recursive: true, force: true });
  // The directory of the sessions is gone: the list of the sessions is
  // empty, and it is not a mistake.
  const res = await scan(run, helper, projects, 25, 2000, "session", [path]);
  assert.equal(res.sessions, 0);
  // The file of the session that is open is looked at all the same: it is
  // not there, and the panel is told so.
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].path, path);
  assert.equal(res.files[0].kind, "missing");
});

test("a file whose header is not whole yet is not a file that is not a session", { skip }, async t => {
  const dir = scratch("timeline-halfheader");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(join(projects, "a"), { recursive: true });
  const path = join(projects, "a", "half.jsonl");
  // The header of the file is written, but the line of it is not whole yet:
  // what the file is, is not known.
  writeFileSync(path, '{"type":"session","id":"half","cwd":"/home/a/project"}');
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.sessions, 0, "the file is not a session yet");
  assert.equal(first.unknown, 1, "the file is not known to be a file that is not a session");
  // The header is written whole: the file is a session now.
  appendFileSync(path, "\n");
  const second = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(second.unknown, 0);
  assert.equal(second.sessions, 1);
  assert.deepEqual(second.files.map(f => f.path), [path]);
});

test("the look at the files is bounded, and it goes on at the poll that follows", { skip }, async t => {
  const dir = scratch("timeline-filebudget");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(join(projects, "a"), { recursive: true });
  // A directory with many files in it.
  for (let i = 0; i < 50; i++) writeFileSync(join(projects, "a", `s${i}.jsonl`), sessionRecord(`s${i}`));
  const before = cacheEnv;
  // The budget of the files is ten: the look at the files is bounded, and it
  // does not grow with the tree.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_FILE_BUDGET: "10" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  // One poll does not look at all the files: the work of it is bounded.
  assert.equal(first.checked, 10, "only ten files are looked at in one poll");
  assert.equal(first.candidates, 10, "only the files that were looked at are known");
  assert.equal(first.incomplete, true, "the list is not whole while a file was not looked at");
  // The look goes on where it stopped: the next poll sees more of the tree.
  const second = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(second.checked, 10);
  assert.equal(second.candidates, 20);
  assert.equal(second.incomplete, true);
  // The look of the whole tree takes as many polls as it takes, and the list
  // is whole only when every file was looked at.
  let last = second;
  for (let i = 0; i < 20 && last.incomplete; i++) last = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(last.incomplete, false, "the list is whole when every file was looked at");
  assert.equal(last.candidates, 50, "the whole tree is known");
  assert.equal(last.sessions, 25, "the sessions that are wanted are found");
});

test("the look at the files is bounded in a tree of many directories too", { skip }, async t => {
  const dir = scratch("timeline-filebudget-dirs");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A tree with many directories, and a session in each of them.
  for (let i = 0; i < 40; i++) {
    mkdirSync(join(projects, `p${i}`), { recursive: true });
    writeFileSync(join(projects, `p${i}`, `s${i}.jsonl`), sessionRecord(`s${i}`));
  }
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_FILE_BUDGET: "10" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  // One poll does not look at all the files of the tree.
  assert.equal(first.checked, 10);
  assert.equal(first.candidates, 10);
  assert.equal(first.incomplete, true, "the list is not whole while a file was not looked at");
  // The look goes on at the poll that follows, and it reaches every file of
  // the tree.
  let last = first;
  for (let i = 0; i < 20 && last.incomplete; i++) last = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(last.incomplete, false);
  assert.equal(last.candidates, 40, "the whole tree is known");
  assert.equal(last.sessions, 25);
});

test("the entries of a directory are bounded, and the list is not whole", { skip }, async t => {
  const dir = scratch("timeline-entries");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A directory with many entries in it: the sessions, and files that are
  // not sessions at all.
  for (let i = 0; i < 40; i++) writeFileSync(join(projects, `s${i}.jsonl`), sessionRecord(`s${i}`));
  for (let i = 0; i < 200; i++) writeFileSync(join(projects, `other${i}.txt`), "not a session");
  const before = cacheEnv;
  // The bound of the entries of the directories is ten: the entries of a
  // directory are looked at, whether they are sessions or not, and the
  // number of them is bounded.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_ENTRY_BUDGET: "10" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  // One poll does not look at the whole of the directory: the work of it
  // does not grow with the size of a directory.
  assert.equal(first.entries, 10, "only ten entries of the directory are looked at");
  assert.ok(first.checked <= 10, "the metadata of the files is looked at a bounded number of times");
  // The directory was not listed whole: what is in it is not known, and the
  // list of the sessions is not whole.
  assert.equal(first.incomplete, true, "the list is not whole while a directory is not whole");
  assert.equal(first.truncated, true, "the list is said to be not whole");
  // The work of the poll that follows is bounded as well.
  const second = await scan(run, helper, projects, 25, 2000, "session");
  assert.ok(second.entries <= 10, "the entries that are looked at are bounded");
  assert.equal(second.incomplete, true);
});

test("the files that were taken away are not candidates any more", { skip }, async t => {
  const dir = scratch("timeline-toptaken");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  for (let i = 0; i < 60; i++) writeFileSync(join(projects, `s${i}.jsonl`), sessionRecord(`s${i}`));
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.candidates, 60, "the files of the directory are known");
  // The newest files are taken away: they are not candidates any more, and
  // they do not take the place of the files that are there.
  for (let i = 0; i < 30; i++) rmSync(join(projects, `s${i}.jsonl`));
  const after = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(after.candidates, 30, "the files that were taken away are not candidates");
  assert.equal(after.unreadable, 0, "the files that are gone are not read");
  assert.ok(!after.files.some(f => f.path.endsWith("s0.jsonl")), "the file that is gone is not a session");
  assert.ok(after.files.some(f => f.path.endsWith("s59.jsonl")), "the files that are there are sessions");
});

test("a directory that was taken away is not in the tree, and a link is not followed", { skip }, async t => {
  const dir = scratch("timeline-symlink");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  const outside = join(dir, "outside");
  mkdirSync(join(projects, "a", "b"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(projects, "a", "b", "s.jsonl"), sessionRecord("inside"));
  writeFileSync(join(outside, "s.jsonl"), sessionRecord("outside"));
  const before = cacheEnv;
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json") };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.candidates, 1, "the file of the tree is a candidate");
  assert.ok(first.files.some(f => f.path.endsWith("a/b/s.jsonl")), "the file of the tree is a session");
  // The directory under a is taken away, and a link to a directory that is
  // outside the projects takes its place.
  rmSync(join(projects, "a", "b"), { recursive: true });
  symlinkSync(outside, join(projects, "a", "b"));
  const second = await scan(run, helper, projects, 25, 2000, "session");
  // The link is not followed: what is behind it is not read.
  assert.ok(!second.files.some(f => f.path.startsWith(outside)), "the directory outside is not read");
  assert.equal(second.candidates, 0, "the directory that is gone is not a candidate");
  assert.equal(second.unreadable, 0, "the files of the directory that is gone are not read");
});

test("a directory that was too big is looked at again when it changes", { skip }, async t => {
  const dir = scratch("timeline-oversize");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  // A tree with many directories, so that the cache of it is used: a tree
  // with few of them is walked whole every time.
  for (let i = 0; i < 100; i++) {
    mkdirSync(join(projects, `p${i}`), { recursive: true });
    writeFileSync(join(projects, `p${i}`, "x.txt"), "not a session");
  }
  // A directory with many entries in it: it is bigger than the bound of
  // the entries, and what is in it is not known.
  const big = join(projects, "big");
  mkdirSync(big, { recursive: true });
  writeFileSync(join(big, "s.jsonl"), sessionRecord("inside"));
  for (let i = 0; i < 200; i++) writeFileSync(join(big, `t${i}.txt`), "not a session");
  const before = cacheEnv;
  // The bound of the entries of the directories: the directory big is
  // bigger than it, and is not listed whole.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_ENTRY_BUDGET: "350" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.incomplete, true, "the list is not whole while a directory is not whole");
  // The directory is not listed again while it does not change: the work of
  // the poll does not grow with the size of it.
  const second = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(second.incomplete, true, "the directory is still not whole");
  assert.ok(second.entries <= 350, "the entries that are looked at are bounded");
  // The directory becomes smaller: it is listed whole again, and the list
  // of the sessions is whole once more.  The clock of the files is waited
  // for: a change of the directory is told by its time, and the times of
  // the filesystems are not always fine.
  await new Promise(resolve => setTimeout(resolve, 20));
  for (let i = 0; i < 200; i++) rmSync(join(big, `t${i}.txt`));
  const third = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(third.incomplete, false, "the directory that was too big was listed whole again");
  // A session that is written to the directory is found at the poll that
  // follows: the directory is not left behind.
  await new Promise(resolve => setTimeout(resolve, 20));
  writeFileSync(join(big, "n.jsonl"), sessionRecord("new"));
  const fourth = await scan(run, helper, projects, 25, 2000, "session");
  assert.ok(fourth.files.some(f => f.path.endsWith("big/n.jsonl")), "the new session is found");
});

test("a link in the way of a directory of the tree is not followed", { skip }, async t => {
  const dir = scratch("timeline-symlink-parent");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  const outside = join(dir, "outside");
  mkdirSync(join(projects, "a", "b"), { recursive: true });
  mkdirSync(join(outside, "b"), { recursive: true });
  writeFileSync(join(projects, "a", "b", "s.jsonl"), sessionRecord("inside"));
  writeFileSync(join(outside, "b", "s.jsonl"), sessionRecord("outside"));
  const before = cacheEnv;
  // The bound of the directories of the walk is two: the walk was in the
  // middle when the poll ended, and it goes on at the directory b, and not
  // at the directory a that holds it.
  cacheEnv = { HERDR_SESSION_CACHE: join(dir, "cache.json"), HERDR_SESSION_DIR_BUDGET: "2" };
  t.after(() => { cacheEnv = before; });
  const first = await scan(run, helper, projects, 25, 2000, "session");
  assert.equal(first.incomplete, true, "the walk of the tree is not done");
  // The directory a is taken away, and a link to a directory that is outside
  // the projects takes its place.
  rmSync(join(projects, "a"), { recursive: true });
  symlinkSync(outside, join(projects, "a"));
  const second = await scan(run, helper, projects, 25, 2000, "session");
  // The link is not followed: what is behind it is not read, and not even
  // looked at.
  assert.ok(!second.files.some(f => f.path.startsWith(outside)), "the directory outside is not read");
  assert.equal(second.candidates, 0, "the file that is behind the link is not a candidate");
  assert.equal(second.unreadable, 0, "the file that is behind the link is not looked at");
});

test("the header of a session is not read through a link in the way of it", { skip }, async t => {
  const dir = scratch("timeline-head-link");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  const outside = join(dir, "outside");
  mkdirSync(join(projects, "a"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  const path = join(projects, "a", "s.jsonl");
  writeFileSync(path, sessionRecord("inside"));
  writeFileSync(join(outside, "s.jsonl"), sessionRecord("outside"));
  // The header of the session is read of the file that is inside.
  const first = await head(run, helper, projects, path, identity(path));
  assert.equal(first.error, null);
  assert.match(first.head, /inside/);
  // The directory of the session is taken away, and a link to a directory
  // that is outside the projects takes its place.
  rmSync(join(projects, "a"), { recursive: true, force: true });
  symlinkSync(outside, join(projects, "a"));
  const second = await head(run, helper, projects, path, identity(path));
  // The link is not followed: what is behind it is not read.
  assert.ok(second.error, "the header of the file behind the link is not read");
  assert.ok(!second.head || !/outside/.test(second.head), "the header of the other file is not taken");
});

test("the bytes of a session are not read through a link in the way of it", { skip }, async t => {
  const dir = scratch("timeline-tail-link");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  const outside = join(dir, "outside");
  mkdirSync(join(projects, "a"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  const path = join(projects, "a", "s.jsonl");
  writeFileSync(path, sessionRecord("inside") + record("the question"));
  writeFileSync(join(outside, "s.jsonl"), sessionRecord("outside") + record("the other question"));
  // The bytes of the session are read of the file that is inside.
  const first = await read(run, helper, projects, path, 0, identity(path));
  assert.ok(!first.error, "the file is read");
  assert.match(first.text, /the question/);
  // The directory of the session is taken away, and a link to a directory
  // that is outside the projects takes its place.
  rmSync(join(projects, "a"), { recursive: true, force: true });
  symlinkSync(outside, join(projects, "a"));
  const second = await read(run, helper, projects, path, 0, identity(path));
  // The link is not followed: what is behind it is not read.
  assert.ok(second.error, "the file behind the link is not read");
  assert.ok(!second.text || !/outside|other question/.test(second.text), "the bytes of the other file are not taken");
});

test("the header of a session is not read through a link in the way of a directory of it", { skip }, async t => {
  const dir = scratch("timeline-head-link-deep");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  const outside = join(dir, "outside");
  mkdirSync(join(projects, "a", "b"), { recursive: true });
  mkdirSync(join(outside, "b"), { recursive: true });
  const path = join(projects, "a", "b", "s.jsonl");
  writeFileSync(path, sessionRecord("inside"));
  writeFileSync(join(outside, "b", "s.jsonl"), sessionRecord("outside"));
  // The link takes the place of the directory that holds the directory of the
  // session, right before the file is opened.
  rmSync(join(projects, "a"), { recursive: true, force: true });
  symlinkSync(outside, join(projects, "a"));
  const got = await head(run, helper, projects, path, "");
  // The link is not followed: what is behind it is not read.
  assert.ok(got.error, "the header of the file behind the link is not read");
  assert.ok(!got.head || !/outside/.test(got.head), "the header of the other file is not taken");
});

// A fifo at the place of a session: it is opened at once, and it is not a
// transcript.  The helper must not wait for a writer that may not come.
const fifo = path => {
  const done = spawnSync("mkfifo", [path]);
  assert.equal(done.status, 0, "the fifo is made");
};

test("the header of a file that is a fifo is not waited for", { skip }, async t => {
  const dir = scratch("timeline-head-fifo");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  const path = join(projects, "s.jsonl");
  // The file of the session is a fifo now, and nobody writes to it.
  fifo(path);
  const started = Date.now();
  const got = await head(run, helper, projects, path, "");
  // The helper does not wait for a writer: the fifo is let go of at once.
  assert.ok(Date.now() - started < 5000, "the helper did not wait for the fifo");
  assert.ok(got.error, "the mistake is said");
  assert.equal(got.kind, "notregular", "the file is not a regular file");
  assert.equal(got.head, null, "the header of the fifo is not read");
});

test("the bytes of a file that is a fifo are not waited for", { skip }, async t => {
  const dir = scratch("timeline-tail-fifo");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(projects, { recursive: true });
  const path = join(projects, "s.jsonl");
  // The file of the session is a fifo now, and nobody writes to it.
  fifo(path);
  const started = Date.now();
  const got = await read(run, helper, projects, path, 0, "");
  // The helper does not wait for a writer: the fifo is let go of at once.
  assert.ok(Date.now() - started < 5000, "the helper did not wait for the fifo");
  assert.ok(got.error, "the mistake is said");
  assert.equal(got.kind, "notregular", "the file is not a regular file");
  assert.ok(!got.text, "the bytes of the fifo are not read");
});

test("the scan of a tree with a fifo in it does not wait for it", { skip }, async t => {
  const dir = scratch("timeline-scan-fifo");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = join(dir, "projects");
  mkdirSync(join(projects, "a"), { recursive: true });
  const path = join(projects, "a", "s.jsonl");
  // The file of the session is a fifo now, and nobody writes to it.
  fifo(path);
  const started = Date.now();
  const got = await scan(run, helper, projects, 25, 2000, "session", [path]);
  // The scan does not wait for a writer: the fifo is let go of at once.
  assert.ok(Date.now() - started < 5000, "the scan did not wait for the fifo");
  assert.ok(got.unreadable >= 1, "the fifo is said to be unreadable");
  const file = got.files.find(f => f.path === path);
  assert.ok(file, "the file that is named after the place is looked at");
  assert.ok(file.error, "the mistake is said");
  assert.equal(file.kind, "notregular", "the file is not a regular file");
});
