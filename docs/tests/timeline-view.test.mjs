// The Timeline panel in the app: the queue of its reads, the sessions that
// are found, and the result that must not land on the screen because the
// session was closed while the file was read.
import test from "node:test";
import assert from "node:assert/strict";
import { events, view } from "./mod-view.mjs";
import { closes, head, read, scan, shows, transcript } from "../../dot_config/herdr-app/mods/over9k-prompts/reader.js";
import { adapter, project } from "../../dot_config/herdr-app/mods/over9k-prompts/commandcode.js";

const source = new URL("../../dot_config/herdr-app/mods/over9k-prompts/main.js", import.meta.url);

// An element that can be built: every method returns the element itself, and
// the children are kept, so that a test can look at what a view shows.
const element = (id = null) => {
  const el = function () { return self; };
  el.elId = id;
  el.kids = [];
  el.texts = [];
  let self = null;
  self = new Proxy(el, {
    get(target, key) {
      if (key === "id") return v => { target.elId = v; return self; };
      if (key === "child") return (...kids) => {
        for (const kid of kids) {
          if (typeof kid === "string") target.texts.push(kid);
          else target.kids.push(kid);
        }
        return self;
      };
      if (key === "children") return kids => { target.kids.push(...kids); return self; };
      if (key in target) return target[key];
      // Every other name is a style of the element, and a style is set by
      // calling it: the element is returned, and it is callable as well.
      return self;
    },
  });
  return self;
};

// The text of an element and of the elements under it.
const texts = el => {
  const out = [];
  const walk = node => {
    if (node == null) return;
    if (typeof node === "string") { out.push(node); return; }
    if (node.texts) out.push(...node.texts);
    for (const kid of node.kids ?? []) walk(kid);
  };
  walk(el);
  return out.join("\n");
};

// The helper of the panel, faked: it says what the real one says - one line
// of JSON, and an exit code - about the files of the test.
const fakeHelper = (opts = {}) => {
  const files = new Map((opts.files ?? []).map(f => [f.path, { text: f.text ?? "", mtime: f.mtime ?? 0, error: f.error ?? null, kind: f.kind ?? null }]));
  const ids = new Map();
  let next = 1;
  // The state of the fake: the directory of the sessions may be gone, and
  // then the scan finds nothing at all.
  const state = { noFiles: false };
  // The identity of a file: it changes when the file is replaced.
  const idOf = path => {
    if (!ids.has(path)) ids.set(path, `1:${next++}`);
    return ids.get(path);
  };
  const headOf = path => {
    const text = files.get(path)?.text ?? "";
    const at = text.indexOf("\n");
    return at < 0 ? null : text.slice(0, at);
  };
  // What is known of one file: its identity, its size and its first line.
  const describe = path => {
    const f = files.get(path);
    if (!f) {
      return { path, dev: null, ino: null, mtime: null, size: null, head: null, headState: null, headError: null, error: "no such file", kind: "missing" };
    }
    if (f.error) {
      return { path, dev: null, ino: null, mtime: null, size: null, head: null, headState: null, headError: null, error: f.error, kind: f.kind ?? "other" };
    }
    const head = headOf(path);
    return {
      path,
      dev: "1",
      ino: idOf(path).split(":")[1],
      mtime: f.mtime,
      size: Buffer.byteLength(f.text, "utf8"),
      head,
      headState: head === null ? "none" : "ok",
      headError: null,
      error: null,
      kind: null,
    };
  };
  const exec = async (cmd, args) => {
    if (cmd !== "python3") return { code: 0, stdout: "" };
    const what = args[1];
    if (what === "scan") {
      if (opts.scanCode) return { code: opts.scanCode, stdout: "", stderr: opts.scanError ?? "" };
      // The files that are named after the place: the session that is open
      // is read all the same.
      const extras = args.slice(6);
      if (state.noFiles) {
        // The directory of the sessions is gone: there are no sessions, and
        // it is not a mistake.  The files that are named after the place are
        // looked at all the same.
        return { code: 0, stdout: JSON.stringify({ files: extras.map(path => describe(path)), sessions: 0, more: false, truncated: false, incomplete: false, unreadable: 0, unknown: 0, walked: 0, listed: 0, reused: 0, candidates: 0, checked: 0 }) };
      }
      const wanted = Number(args[3]);
      const limit = Number(opts.scanLimit ?? args[4]);
      const marker = args[5];
      // The newest files come first. The walk is one walk: the files are
      // looked at until the sessions that are wanted are found, and the bound
      // of them is said when it is reached.
      const newest = [...files.entries()].sort((a, b) => b[1].mtime - a[1].mtime || (a[0] < b[0] ? 1 : -1));
      const list = [];
      const seen = new Set();
      let sessions = 0;
      let examined = 0;
      // The candidates whose header could not be read: what they are, is not
      // known, and the list of the sessions is not whole because of them.
      let unreadable = 0;
      // The candidates that hold no whole line yet: what they are, is not
      // known either.
      let unknown = 0;
      let truncated = false;
      for (const [path] of newest) {
        if (limit > 0 && examined >= limit) break;
        examined += 1;
        const d = describe(path);
        if (d.error || d.headState === "long" || d.headState === "decode") {
          // The file could not be read: what it is, is not known, and it is
          // not a file that is not a session.
          unreadable += 1;
          continue;
        }
        if (d.headState === "none") {
          // The file holds no whole line yet: it is not a file that is not a
          // session, and the list of the sessions is not whole because of
          // it.
          unknown += 1;
          continue;
        }
        // A file is a session when its own first record says so.
        let isSession = false;
        if (d.headState === "ok") {
          try {
            const rec = JSON.parse(d.head);
            isSession = Boolean(rec && rec.type === marker);
          } catch {
            isSession = false;
          }
        }
        if (!isSession) continue;
        list.push(d);
        seen.add(path);
        sessions += 1;
        if (sessions >= wanted) break;
      }
      // More candidates are in the tree than the bound allows: the list is
      // not whole, and it is said so.
      if (limit > 0 && newest.length > limit && sessions < wanted) truncated = true;
      // The files that are named after the place are read all the same.
      for (const path of extras) {
        if (seen.has(path)) continue;
        list.push(describe(path));
      }
      return { code: 0, stdout: JSON.stringify({ files: list, sessions, more: truncated, truncated, incomplete: Boolean(opts.incomplete), unreadable, unknown, walked: newest.length, listed: newest.length, reused: 0, candidates: newest.length, checked: newest.length }) };
    }
    if (what === "head") {
      const path = args[3];
      const want = args[4];
      const f = files.get(path);
      if (want && f && want !== idOf(path)) return { code: 2, stdout: "" };
      const d = describe(path);
      return { code: 0, stdout: JSON.stringify(d) };
    }
    if (what === "tail") {
      const path = args[3];
      const from = Number(args[4]);
      const want = args[5];
      const mode = args[6] || "";
      const f = files.get(path);
      if (!f) return { code: 1, stdout: JSON.stringify({ error: "no such file", kind: "missing" }) };
      // Another file is at the place of the one that was chosen: its bytes are
      // not read at all.
      if (want && want !== idOf(path)) return { code: 2, stdout: "" };
      const buf = Buffer.from(f.text, "utf8");
      if (from > buf.length) return { code: 3, stdout: JSON.stringify({ error: "the file is shorter than the place of the read", kind: "short", size: buf.length }) };
      // One line: a record that is bigger than the bound of a read is read as
      // one line, with the bound of a record.
      if (mode === "line") {
        const at = buf.indexOf(10, Math.min(from, buf.length));
        if (at < 0) {
          return { code: 0, stdout: JSON.stringify({ end: from, state: "none", first: false, text: "", more: false }) };
        }
        const end = at + 1;
        return {
          code: 0,
          stdout: JSON.stringify({
            end,
            state: end === buf.length ? "whole" : "tail",
            first: false,
            text: buf.subarray(from, end).toString("utf8"),
            more: end < buf.length,
          }),
        };
      }
      // A read may be bounded: a piece of the file is read, and the answer
      // says that there is more of it to read.
      const piece = opts.chunkSize ? buf.subarray(Math.min(from, buf.length), Math.min(from, buf.length) + opts.chunkSize) : buf.subarray(Math.min(from, buf.length));
      const data = piece;
      const first = from > 0 && data.length > 0 && buf[from - 1] !== 10;
      const more = from + data.length < buf.length;
      const at = data.lastIndexOf(10);
      if (at < 0) return { code: 0, stdout: JSON.stringify({ end: from, state: "none", first, text: "" }) };
      const start = first ? data.indexOf(10) + 1 : 0;
      const whole = data.subarray(start, at + 1).toString("utf8");
      // A range that holds no content at all holds no whole line.
      if (!whole.replace(/^\n+/, "").replace(/\n+$/, "")) {
        return { code: 0, stdout: JSON.stringify({ end: from, state: "none", first, text: "" }) };
      }
      const state = at === data.length - 1 && !more ? "whole" : "tail";
      return { code: 0, stdout: JSON.stringify({ end: from + at + 1, state, first, text: whole, more }) };
    }
    return { code: 3, stdout: "", stderr: "unknown command" };
  };
  return {
    exec,
    state,
    // A file of the test is written to: it is another file now.
    write(path, text) {
      files.set(path, { text, mtime: (files.get(path)?.mtime ?? 0) + 1, error: null, kind: null });
      ids.set(path, `1:${next++}`);
    },
    // A file of the test is written to: it is the same file, and it is
    // longer.
    append(path, text) {
      const f = files.get(path);
      files.set(path, { text: (f?.text ?? "") + text, mtime: (f?.mtime ?? 0) + 1, error: null, kind: null });
    },
    remove(path) {
      files.delete(path);
    },
  };
};

// A panel whose host is a test: the sessions are given, and the read of a
// file is waited for by hand.
const panel = async (opts = {}) => {
  const calls = [];
  const state = { focus: opts.focus ?? { cwd: "/home/a/project" }, gate: opts.gate ?? null };
  const helper = fakeHelper(opts);
  const host = {
    View: class {},
    div: () => element(),
    svg: () => element(),
    h_flex: () => element(),
    v_flex: () => element(),
    Scrollbar: { vertical: () => element() },
    // The panel does not poll in a test: the test drives it.
    checking: () => true,
    home: () => "/home/a",
    appHome: () => "/app",
    theme: () => ({}),
    window: () => ({ visible: true }),
    focused: () => state.focus,
    exec: async (cmd, args, opts_) => {
      calls.push([cmd, args, opts_]);
      const gated = state.gate ? await state.gate(cmd, args) : null;
      return gated ?? helper.exec(cmd, args);
    },
    // The reader is imported by the mod; the test gives the same one.
    closes,
    head,
    read,
    scan,
    shows,
    transcript,
    adapter,
    project,
  };
  const v = view(source, host);
  const { cx } = events();
  v.init({}, cx);
  // The sessions that are found are the sessions of the test.
  try {
    v.sessions = await v.list();
  } catch {
    // A scan that failed is said by the panel, and the list it had is kept.
    v.sessions = [];
  }
  return { v, cx, calls, state, helper };
};

// A record of a session.
const message = (role, text) => JSON.stringify({ type: "message", message: { role, content: [{ type: "text", text }] } }) + "\n";
// The header of a session. A session whose project is not known has no
// cwd in it.
const header = (cwd = "/home/a/project", id = "x") =>
  JSON.stringify(cwd ? { type: "session", id, cwd } : { type: "session", id }) + "\n";

test("one read at a time: the second waits for the first", async () => {
  const { v } = await panel();
  const order = [];
  let open = null;
  const first = v.run(async () => {
    order.push("first");
    await new Promise(resolve => { open = resolve; });
    order.push("first done");
  });
  const second = v.run(async () => { order.push("second"); });
  await new Promise(resolve => setTimeout(resolve, 10));
  // The second read has not started: the first one is still reading.
  assert.deepEqual(order, ["first"]);
  open();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first", "first done", "second"]);
});

test("a session that was closed while its file was read is not shown", async () => {
  let release = null;
  const { v, cx, state } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    gate: (cmd, args) => {
      if (args[1] !== "tail") return null;
      return new Promise(resolve => { release = () => resolve({ code: 0, stdout: "" }); });
    },
  });
  const opened = v.open("/tmp/session.jsonl", cx);
  await new Promise(resolve => setTimeout(resolve, 10));
  // The focus moves to another project while the file is read: the session is
  // closed.
  state.focus = { cwd: "/home/b/project" };
  await v.poll(cx);
  assert.equal(v.selected, null);
  // The read ends after that: the turns of the closed session do not land on
  // the screen.
  release();
  await opened;
  assert.equal(v.turns.length, 0);
});

test("the turns of the session that is open are shown", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].question, "the question");
});

test("the session that is open is one thing, and it says what it is", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  // The state of the session that is open is one object, and not a set of
  // fields that may disagree with each other.
  assert.equal(v.openSession.path, "/tmp/session.jsonl");
  assert.equal(v.openSession.cwd, "/home/a/project");
  assert.equal(v.openSession.status, "ready");
  assert.equal(v.openSession.error, null);
  assert.equal(v.openSession.turns.length, 1);
});

test("a file that was replaced by an empty one is read again", async () => {
  const { v, cx, helper, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // Another file is at the place of the one that was read, and it is empty:
  // what was read of the old one is gone.
  helper.write("/tmp/session.jsonl", "");
  await v.poll(cx);
  assert.equal(v.turns.length, 0);
});

test("a file that was replaced by another session is not shown as the session that was open", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // Another file is at the place of the session: it holds another session, of
  // another project. The conversation that was open is not shown in its place.
  helper.write("/tmp/session.jsonl", header("/home/b/project", "other") + message("user", "another question"));
  await v.poll(cx);
  assert.equal(v.turns.length, 0, "the conversation of the other session is not shown");
  assert.equal(v.openSession.status, "replaced");
  assert.ok(v.openSession.error, "the panel says why");
});

test("a file that was replaced by a file that is not a session is not shown", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The file that is there now says nothing about a session: it is not one,
  // and the conversation that was open is not shown in its place.
  helper.write("/tmp/session.jsonl", message("user", "not a session"));
  await v.poll(cx);
  assert.equal(v.turns.length, 0);
  assert.equal(v.openSession.status, "replaced");
});

test("a file that was replaced by the same session is read again", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The file was written and replaced, and it holds the same session: the
  // conversation is read again from the file that is there now.
  helper.write("/tmp/session.jsonl", header() + message("user", "the question") + message("assistant", "the answer"));
  await v.poll(cx);
  assert.equal(v.openSession.status, "ready");
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].question, "the question");
  assert.equal(v.turns[0].answer, "the answer");
});

test("a transcript that grew a lot is read in pieces, and all of it is shown", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    chunkSize: 100,
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // A lot was written at once: the read is bounded, and the rest of it is
  // read by the polls that follow.
  helper.append("/tmp/session.jsonl", message("assistant", "the answer") + message("user", "another question"));
  await v.poll(cx);
  assert.equal(v.openSession.status, "ready");
  assert.equal(v.turns.length, 2);
  assert.equal(v.turns[1].question, "another question");
});

test("one poll walks the tree of the sessions once", async () => {
  const files = [];
  for (let i = 0; i < 40; i++) files.push({ path: `/tmp/s${i}.jsonl`, text: header(), mtime: i });
  const { v, cx, calls } = await panel({ files });
  const before = calls.length;
  await v.poll(cx);
  const scans = calls.slice(before).filter(c => c[1][1] === "scan");
  // The tree is walked once, and not once for every part of the list.
  assert.equal(scans.length, 1);
});

test("a list that is not whole is said, and not shown as a whole one", async () => {
  const files = [];
  for (let i = 0; i < 30; i++) files.push({ path: `/tmp/n${i}.jsonl`, text: "not a session\n", mtime: 1000 + i });
  const { v, cx } = await panel({ files, scanLimit: 2 });
  await v.poll(cx);
  // The bound of the files that are looked at was reached before the
  // sessions that were wanted were found: the list is not whole, and the
  // panel says so.
  assert.equal(v.listIncomplete, true);
  assert.match(texts(v.listView({ dim: "dim", muted: "muted" })), /not whole/);
});

test("a session that is not among the newest ones is closed with its project", async () => {
  const { v, cx, state } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The session is not among the newest ones any more: the list of the
  // sessions does not hold it.
  v.sessions = [];
  // The focus moves to another project.
  state.focus = { cwd: "/home/b/project" };
  await v.poll(cx);
  // The conversation of the project that was here is not shown to the agent
  // that is here now.
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
});

test("a session that is not among the newest ones is read all the same", async () => {
  const files = [];
  for (let i = 0; i < 25; i++) files.push({ path: `/tmp/s${i}.jsonl`, text: header(), mtime: i });
  files.push({ path: "/tmp/session.jsonl", text: header() + message("user", "the question"), mtime: 100 });
  const { v, cx } = await panel({ files });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The list is looked at again: the session that is open is read all the
  // same, and what was written since the last read is read too.
  v.sessions = await v.list();
  v.sessions.find(s => s.path === "/tmp/session.jsonl").size += 10;
  await v.poll(cx);
  assert.equal(v.turns.length, 1);
});

test("a session that is not among the newest ones keeps its project", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  // The session is not among the newest ones: the list does not hold it.
  v.sessions = [];
  await v.open("/tmp/session.jsonl", cx);
  // The project of the session that is open is known all the same: the
  // header of the file says where it was started.
  assert.equal(v.openCwd, "/home/a/project");
});

test("a focus that moves while the sessions are scanned closes the session", async () => {
  const focus = { cwd: "/home/a/project" };
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    focus,
    gate: (cmd, args) => {
      // The focus moves to another project while the sessions are scanned.
      if (args[1] === "scan") focus.cwd = "/home/b/project";
      return null;
    },
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.openCwd, "/home/a/project");
  await v.poll(cx);
  // The conversation of the project that was here is not shown to the agent
  // that is here now.
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
});

// The sessions of Command Code: how they are found, and what is said of them.
test("the sessions are found, and the newest is the first", async () => {
  const { v, calls } = await panel({
    files: [
      { path: "/tmp/old.jsonl", text: header(), mtime: 10 },
      { path: "/tmp/new.jsonl", text: header(), mtime: 30 },
      { path: "/tmp/middle.jsonl", text: header(), mtime: 20 },
    ],
  });
  const sessions = await v.list();
  // The newest session is the first one.
  assert.equal(sessions.map(s => s.path).join(","), "/tmp/new.jsonl,/tmp/middle.jsonl,/tmp/old.jsonl");
  // The header of a session says where it was started.
  assert.equal(sessions[0].cwd, "/home/a/project");
  // The identity of the file is the device and the inode of it, and not the id
  // of the session.
  assert.match(sessions[0].file, /^1:\d+$/);
  // The sessions are found by the helper, and the paths of them are not
  // parsed out of a line of text.
  const scanCall = calls.find(c => c[0] === "python3" && c[1][1] === "scan");
  assert.ok(scanCall, "the sessions are found");
});

test("the list shows the newest 25 sessions", async () => {
  const files = [];
  for (let i = 0; i < 26; i++) files.push({ path: `/tmp/s${i}.jsonl`, text: header(), mtime: i });
  const { v } = await panel({ files });
  const sessions = await v.list();
  v.sessions = sessions;
  // The list shows the newest ones.
  assert.equal(v.shown().length, 25);
  assert.equal(v.shown()[0].path, "/tmp/s25.jsonl");
});

test("the sessions are found even when many files are not sessions", async () => {
  // A file of the projects directory that is not a session does not count as
  // one: the batch that comes after it is read as well.
  const files = [];
  for (let i = 0; i < 90; i++) files.push({ path: `/tmp/n${i}.jsonl`, text: "not a session\n", mtime: 1000 + i });
  for (let i = 0; i < 30; i++) files.push({ path: `/tmp/s${i}.jsonl`, text: header(), mtime: i });
  const { v } = await panel({ files });
  const sessions = await v.list();
  // The list holds the newest sessions that were found, and not a bound of
  // the files that were looked at.
  assert.equal(sessions.length, 25);
  assert.ok(sessions.every(s => s.path.startsWith("/tmp/s")));
});

test("a file that says nothing about a session is not a session", async () => {
  const { v } = await panel({
    files: [{ path: "/tmp/odd.jsonl", text: "not json at all\n", mtime: 10 }],
  });
  const sessions = await v.list();
  // The file says nothing about a session: it is not shown as one.
  assert.equal(sessions.length, 0);
});

test("a file whose header could not be read is not known to be a session", async () => {
  const { v } = await panel({
    files: [{ path: "/tmp/odd.jsonl", text: "", mtime: 10, error: "permission denied", kind: "denied" }],
  });
  const sessions = await v.list();
  // The header could not be read: what the file is, is not known. It is not
  // a file that is not a session, and it is not listed as one.
  assert.equal(sessions.length, 0);
});

test("a record that is bigger than the window is read again with a wider one", async () => {
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "x".repeat(4000)) }],
  });
  // The window of the first read is small, so that the test needs no big file.
  v.firstBytes = 100;
  await v.open("/tmp/session.jsonl", cx);
  // The file was read again with a wider window, and the record is shown
  // once.
  const reads = calls.filter(c => c[1][1] === "tail");
  assert.ok(reads.length > 1, "the file was read again");
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].question, "x".repeat(4000));
});

test("a session of service records alone is not read whole", async () => {
  let text = header();
  for (let i = 0; i < 200; i++) text += JSON.stringify({ type: "model_change", model: `m${i}` }) + "\n";
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text }],
  });
  v.firstBytes = 500;
  await v.open("/tmp/session.jsonl", cx);
  // There is no turn in the session: the file is not read whole for it, and
  // the window does not grow.
  const reads = calls.filter(c => c[1][1] === "tail");
  assert.equal(reads.length, 1, "the file was read once");
  assert.ok(Number(reads[0][1][4]) > 0, "the file was read from its end");
  assert.equal(v.turns.length, 0);
});

test("a session of records of an unknown kind is not read whole", async () => {
  let text = header();
  for (let i = 0; i < 200; i++) text += JSON.stringify({ type: `kind_${i}`, value: i }) + "\n";
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text }],
  });
  v.firstBytes = 500;
  await v.open("/tmp/session.jsonl", cx);
  const reads = calls.filter(c => c[1][1] === "tail");
  assert.equal(reads.length, 1, "the file was read once");
  assert.ok(Number(reads[0][1][4]) > 0, "the file was read from its end");
  assert.equal(v.turns.length, 0);
});

test("the turns that are in the window are shown, and a record that is not whole is not waited for", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") + message("assistant", "the answer") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].answer, "the answer");
});

test("the turns before a record that is not whole yet are shown", async () => {
  const { v, cx } = await panel({
    files: [{
      path: "/tmp/session.jsonl",
      // A turn, and a record that is written to and is not whole yet.
      text: header() + message("user", "the question") + JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "y".repeat(4000) }] } }),
    }],
  });
  v.firstBytes = 500;
  await v.open("/tmp/session.jsonl", cx);
  // The turn that is whole is shown, and the record that is not whole is
  // read again when it is.
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].question, "the question");
});

test("a scan that failed is said, and not taken for an empty list", async () => {
  const { v, cx } = await panel({ scanCode: 1, scanError: "no such directory" });
  const before = v.sessions.length;
  await v.poll(cx);
  // The scan that failed is not an empty list: the panel says what went
  // wrong, and keeps the list it had.
  assert.ok(v.scanError, "the panel says what went wrong");
  assert.match(String(v.scanError), /no such directory/);
  assert.equal(v.sessions.length, before);
});

test("a scan that timed out is said, and not taken for an empty list", async () => {
  const { v, cx } = await panel({ scanCode: 124, scanError: "the scan timed out" });
  const before = v.sessions.length;
  await v.poll(cx);
  // The list that was there is kept: a scan that failed is not an empty list.
  assert.ok(v.scanError, "the panel says what went wrong");
  assert.equal(v.sessions.length, before);
});

test("a file that could not be read is said, and the turns are kept", async () => {
  let reads = 0;
  const { v, cx, helper, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    gate: (cmd, args) => {
      if (args[1] !== "tail") return null;
      reads += 1;
      if (reads === 1) return null;
      return { code: 1, stdout: JSON.stringify({ error: "permission denied", kind: "denied" }) };
    },
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The file was written to, and it could not be read: the panel says so,
  // and keeps the turns it has.
  helper.append("/tmp/session.jsonl", message("assistant", "the answer"));
  await v.poll(cx);
  assert.ok(v.openSession.error, "the panel says what went wrong");
  assert.equal(v.turns.length, 1);
  // What is on the screen is from the last read, and the panel says so.
  assert.equal(v.stale, true);
  assert.match(texts(v.turnsView({ dim: "dim", muted: "muted" })), /last read/);
});

test("a file that is not there any more is not shown as the last read of it", async () => {
  let reads = 0;
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    gate: (cmd, args) => {
      if (args[1] !== "tail") return null;
      reads += 1;
      if (reads === 1) return null;
      // The file is not there any more: the read of it fails, and it is said
      // that the file is gone.
      return { code: 1, stdout: JSON.stringify({ error: "no such file", kind: "missing" }) };
    },
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  helper.append("/tmp/session.jsonl", message("assistant", "the answer"));
  await v.poll(cx);
  // The file is gone: what was read of it is not shown in its place, and it
  // is not shown as the last read either.
  assert.equal(v.turns.length, 0);
  assert.equal(v.unavailable, true);
  assert.equal(v.openSession.error, null);
  assert.match(texts(v.turnsView({ dim: "dim", muted: "muted" })), /not there any more/);
});

test("a session whose header could not be read is not shown as one whose project is not known", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: "", error: "permission denied", kind: "denied" }],
  });
  // The header could not be read: the mistake is said, and it is not turned
  // into a session whose project is not known.
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.openSession.status, "error");
  assert.ok(v.openSession.error);
  assert.equal(v.notice, null);
});

test("a session whose file is gone is not shown as one whose project is not known", async () => {
  const { v, cx } = await panel({ files: [] });
  await v.open("/tmp/session.jsonl", cx);
  // The file is not there: the session is not there, and the panel says so.
  assert.equal(v.openSession.status, "unavailable");
  assert.equal(v.notice, null);
});

test("a session whose project is not known is not opened in the place of a focused project", async () => {
  const { v, cx, state } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header(null) + message("user", "the question") }],
  });
  // The header of the session says nothing about the project it belongs to.
  v.sessions = [{ path: "/tmp/session.jsonl", cwd: null, size: 100, file: "1:2", mtime: 0, name: "project", isSession: true }];
  await v.open("/tmp/session.jsonl", cx);
  // The session may be of another project: it is not shown in the place of
  // the project that is focused, and the panel says why.
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
  assert.ok(v.notice, "the panel says why the session is not shown");
  // The panel says why, and the list says it as well.
  assert.match(texts(v.listView({ dim: "dim", muted: "muted" })), /not known/);
  // The focus moves to another project: the session stays closed.
  state.focus = { cwd: "/home/b/project" };
  await v.poll(cx);
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
});

test("a session whose project is not known is opened when no project is focused", async () => {
  const { v, cx, state } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header(null) + message("user", "the question") }],
  });
  // There is no focused project: there is no other project to show the
  // session in the place of.
  state.focus = null;
  v.sessions = [{ path: "/tmp/session.jsonl", cwd: null, size: 100, file: "1:2", mtime: 0, name: "project", isSession: true }];
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.selected, "/tmp/session.jsonl");
  assert.equal(v.turns.length, 1);
  assert.equal(v.notice, null);
});

test("a session whose project is known is opened in the place of another focused project", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/b/project") + message("user", "the question") }],
  });
  // The row of the list names the session: its id and its project are what
  // the header of the file says.
  v.sessions = [{ path: "/tmp/session.jsonl", id: "x", cwd: "/home/b/project", size: 100, file: "1:2", mtime: 0, name: "project", isSession: true }];
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.selected, "/tmp/session.jsonl");
  assert.equal(v.turns.length, 1);
  assert.equal(v.notice, null);
});

test("a session whose focus moves while it is opened is closed with the focus", async () => {
  const { v, cx, state } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
    gate: (cmd, args) => {
      // The header of a session that is not among the newest ones is read
      // when it is opened: the focus moves while it is read.
      if (args[1] === "head") state.focus = { cwd: "/home/b/project" };
      return null;
    },
  });
  v.sessions = [];
  // The focus moved while the session was opened: what is open is closed with
  // the focus, as it is when the focus moves at any other time.
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
});

test("a session that is not there any more is not shown as it is", async () => {
  const { v, cx, helper, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The session is gone: the file of it is not there any more.
  helper.remove("/tmp/session.jsonl");
  await v.poll(cx);
  // The turns of a file that is not there are not shown as the turns of a
  // session.
  assert.equal(v.turns.length, 0);
  assert.equal(v.unavailable, true);
  assert.match(texts(v.turnsView({ dim: "dim", muted: "muted" })), /not there any more/);
});

test("the identity of the file is checked when the file is read", async () => {
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  // The read is given the identity of the file that was found when the
  // sessions were scanned: the helper checks it in the same operation that
  // reads the bytes.
  const readCall = calls.find(c => c[0] === "python3" && c[1][1] === "tail");
  assert.ok(readCall, "the file is read");
  assert.match(readCall[1][5], /^1:\d+$/);
});

test("the session that is open does not wait for the reading of the one that was open before it", async () => {
  let release = null;
  let held = false;
  const { v, cx } = await panel({
    files: [
      { path: "/tmp/one.jsonl", text: header() + message("user", "the question") },
      { path: "/tmp/two.jsonl", text: header() + message("user", "another question") },
    ],
    gate: (cmd, args) => {
      if (args[1] !== "tail") return null;
      // Only the first read is held: the read of the session that is opened
      // after it is not.
      if (held) return null;
      held = true;
      return new Promise(resolve => { release = () => resolve({ code: 0, stdout: "" }); });
    },
  });
  const opened = v.open("/tmp/one.jsonl", cx);
  await new Promise(resolve => setTimeout(resolve, 10));
  // Another session is opened while the file of the first one is read: the
  // choice of the session does not wait for the reading of the old one.
  const other = v.open("/tmp/two.jsonl", cx);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(v.selected, "/tmp/two.jsonl");
  release();
  await Promise.all([opened, other]);
  // The turns of the session that was read are the ones of the session that
  // is open.
  assert.equal(v.selected, "/tmp/two.jsonl");
});

test("a row of the list that is out of date does not open the session that took its place", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/a/project", "one") + message("user", "the question") }],
  });
  // The list is looked at: the row names the session "one", of the project
  // that is focused.
  await v.poll(cx);
  assert.equal(v.sessions.find(s => s.path === "/tmp/session.jsonl").id, "one");
  // The file at that place is another session now: the same project, and
  // another id.
  helper.write("/tmp/session.jsonl", header("/home/a/project", "two") + message("user", "another question"));
  await v.open("/tmp/session.jsonl", cx);
  // The session that took the place of the one that was chosen is not opened
  // in the place of it.
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
  assert.ok(v.notice, "the panel says that the row of the list is out of date");
  // The list is looked at again, and the row names the session that is there
  // now.
  assert.equal(v.sessions.find(s => s.path === "/tmp/session.jsonl").id, "two");
});

test("a row of the list that names no id does not open the session that took its place", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/a/project", null) + message("user", "the question") }],
  });
  // The list is looked at: the row names a session of the project that is
  // focused, and its header holds no id.
  await v.poll(cx);
  const row = v.sessions.find(s => s.path === "/tmp/session.jsonl");
  assert.equal(row.id, null);
  assert.equal(row.cwd, "/home/a/project");
  // The file at that place is another session now: the same project, and
  // another id.  The row does not name an id, and one field that is the
  // same does not say that it is the same conversation.
  helper.write("/tmp/session.jsonl", header("/home/a/project", "two") + message("user", "another question"));
  await v.open("/tmp/session.jsonl", cx);
  // The session that took the place of the one that was chosen is not opened
  // in the place of it.
  assert.equal(v.selected, null);
  assert.equal(v.turns.length, 0);
  assert.ok(v.notice, "the panel says that the row of the list is out of date");
});

test("a file of the sessions that could not be read is said, and the list is not shown as a whole one", async () => {
  const { v, cx } = await panel({
    files: [
      { path: "/tmp/session.jsonl", text: header() + message("user", "the question"), mtime: 10 },
      // The header of this file may not be read: what it is, is not known.
      { path: "/tmp/denied.jsonl", text: "", mtime: 20, error: "permission denied", kind: "denied" },
    ],
  });
  await v.poll(cx);
  // The list is not whole: a file of it could not be read, and the panel says
  // so instead of showing a whole list that is not one.
  assert.equal(v.listUnreadable, 1);
  assert.match(texts(v.listView({ dim: "dim", muted: "muted" })), /could not be read/);
});

test("a walk of the sessions that did not finish is said, and the list is not shown as a whole one", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question"), mtime: 10 }],
    // The walk of the tree did not finish: a directory that was not visited
    // may hold a session that is newer.
    incomplete: true,
  });
  await v.poll(cx);
  // The list is not whole: the panel says so instead of showing a whole list
  // that is not one.
  assert.equal(v.listIncomplete, true);
  assert.match(texts(v.listView({ dim: "dim", muted: "muted" })), /did not finish/);
});

test("a transcript that is read in pieces is not shown as a whole one before it is read whole", async () => {
  let text = header();
  for (let i = 0; i < 12; i++) text += message("user", `the question ${i}`) + message("assistant", `the answer ${i}`);
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text }],
    // The read of the helper is bounded: the file is read in pieces.
    chunkSize: 200,
  });
  await v.open("/tmp/session.jsonl", cx);
  // The work of one poll is bounded: the file is bigger than the bound of
  // it, and what is on the screen is a part of the transcript.
  assert.equal(v.openSession.status, "partial");
  assert.ok(v.openSession.transcript.snapshot().offset > 0, "what was read is kept");
  assert.match(texts(v.turnsView({ dim: "dim", muted: "muted" })), /not read whole/);
  const first = calls.filter(c => c[1][1] === "tail").map(c => Number(c[1][4]));
  // The polls that follow read the rest of it, and they do not read the same
  // bytes twice.
  for (let i = 0; i < 5 && v.openSession.status !== "ready"; i++) await v.poll(cx);
  assert.equal(v.openSession.status, "ready");
  assert.equal(v.turns.length, 12);
  const all = calls.filter(c => c[1][1] === "tail").map(c => Number(c[1][4]));
  for (let i = 1; i < all.length; i++) assert.ok(all[i] > all[i - 1], "the read moves on");
  assert.ok(all[all.length - 1] > first[first.length - 1], "the rest of the file is read");
});

test("the work of one poll is bounded, and the first read is a read too", async () => {
  let text = header();
  for (let i = 0; i < 12; i++) text += message("user", `the question ${i}`) + message("assistant", `the answer ${i}`);
  const { v, cx, calls } = await panel({
    files: [{ path: "/tmp/session.jsonl", text }],
    // The read of the helper is bounded: the file is read in pieces.
    chunkSize: 200,
  });
  await v.open("/tmp/session.jsonl", cx);
  const before = calls.filter(c => c[1][1] === "tail").length;
  await v.poll(cx);
  const after = calls.filter(c => c[1][1] === "tail").length;
  // The budget of the poll is four reads of the file: the first read is a
  // read too, and not a read after the first one.
  assert.equal(after - before, 4);
});

test("a record that is bigger than the bound of a read is read whole", async () => {
  const body = "q".repeat(500);
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", body) }],
    // The read of the helper is bounded: the record is bigger than the read.
    chunkSize: 100,
  });
  await v.open("/tmp/session.jsonl", cx);
  // The record is whole: it is read as one line, and the answer of it is
  // there.
  assert.equal(v.turns.length, 1);
  assert.equal(v.turns[0].question, body);
  assert.equal(v.openSession.status, "ready");
});

test("the session that is open is not shown when the whole directory of the sessions is gone", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header() + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The whole directory of the sessions is gone: the scan finds nothing at
  // all, and the file of the session is not there any more.
  helper.remove("/tmp/session.jsonl");
  helper.state.noFiles = true;
  await v.poll(cx);
  // What was read of the file is not shown in its place, and it is not shown
  // as the last read either: the file is not there.
  assert.equal(v.turns.length, 0);
  assert.equal(v.unavailable, true);
  assert.match(texts(v.turnsView({ dim: "dim", muted: "muted" })), /not there any more/);
});

test("a file whose header is not whole yet is not a file that is not a session", async () => {
  const { v, cx } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: "", mtime: 10 }],
  });
  await v.poll(cx);
  // The file holds no whole line: what it is, is not known, and the list of
  // the sessions is not whole because of it.
  assert.equal(v.listUnknown, 1);
  assert.equal(v.listIncomplete, true);
  assert.match(texts(v.listView({ dim: "dim", muted: "muted" })), /whole first line/);
});

test("the identity of a session is its id and its project, and both of them are needed", async () => {
  const { v } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/a/project", "one") }],
  });
  const open = { sessionId: "one", cwd: "/home/a/project" };
  // The same session: the identity of it is confirmed.
  assert.equal(v.sameSession(open, { id: "one", cwd: "/home/a/project" }), true);
  // Another id: another conversation.
  assert.equal(v.sameSession(open, { id: "two", cwd: "/home/a/project" }), false);
  // Another project: another conversation.
  assert.equal(v.sameSession(open, { id: "one", cwd: "/home/b/project" }), false);
  // A header without an id says nothing about the identity of the session.
  assert.equal(v.sameSession(open, { id: null, cwd: "/home/a/project" }), false);
  // A header without a project says nothing about it either.
  assert.equal(v.sameSession(open, { id: "one", cwd: null }), false);
  // One field that is the same is not enough: a file that was replaced may
  // hold another session.
  assert.equal(v.sameSession(open, { id: null, cwd: "/home/a/project" }), false);
  assert.equal(v.sameSession(open, { id: "one", cwd: null }), false);
});

test("a file that was replaced by a session without an id is not shown as the session that was open", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/a/project", "one") + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The file at that place holds a session without an id: the identity of
  // the session is not confirmed, and the conversation that was open is not
  // shown in its place.
  helper.write("/tmp/session.jsonl", JSON.stringify({ type: "session", cwd: "/home/a/project" }) + "\n" + message("user", "another question"));
  await v.poll(cx);
  assert.equal(v.turns.length, 0, "the conversation of the other session is not shown");
  assert.equal(v.openSession.status, "replaced");
});

test("a file that was replaced by a session without a project is not shown as the session that was open", async () => {
  const { v, cx, helper } = await panel({
    files: [{ path: "/tmp/session.jsonl", text: header("/home/a/project", "one") + message("user", "the question") }],
  });
  await v.open("/tmp/session.jsonl", cx);
  assert.equal(v.turns.length, 1);
  // The file at that place holds a session without a project: the identity
  // of the session is not confirmed.
  helper.write("/tmp/session.jsonl", JSON.stringify({ type: "session", id: "one" }) + "\n" + message("user", "another question"));
  await v.poll(cx);
  assert.equal(v.turns.length, 0, "the conversation of the other session is not shown");
  assert.equal(v.openSession.status, "replaced");
});
