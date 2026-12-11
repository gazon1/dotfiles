// The panel and the diff, one shared store: the path a publication takes.
//
//   GitPanel.read() -> publishState() -> setShared() -> the diff is told ->
//   GitDiff.published() -> lists() -> read() -> the files of the working tree
//
// Nothing is prepared by hand: the panel reads a real repository with real Git and publishes
// what it found, and the diff reads what the panel published. The state of the diff is what
// the pane shows, so the tests look at the files it lists and at the diff it draws.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";
import * as gitParsers from "../git-panel-gpt/git.js";
import * as gitShared from "../git-panel-gpt/shared-state.js";
import { layout as lanes, TOP, MID } from "../git-panel-gpt/lanes.js";
import * as diffMod from "./diff.js";
import * as review from "./review.js";
import * as syntax from "./syntax.js";
import * as wrap from "./wrap.js";

const STATE = "git-panel-gpt.state";

// An element that takes anything and gives it back: the tests do not look at what is drawn.
function chain() {
  const el = new Proxy({}, {
    get(_target, prop) {
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return () => el;
    },
  });
  return el;
}

function makeCx() {
  const jobs = [];
  const cx = {
    notify() {},
    spawn(fn) { jobs.push(fn(cx)); },
    sleep(ms = 0) { return new Promise((resolve) => setTimeout(resolve, ms)); },
    timer: { every() {}, after() {} },
    focus_handle: () => ({ focus() {} }),
    async settle() { while (jobs.length) { const batch = jobs.splice(0); for (const job of batch) await job; } },
  };
  return cx;
}

function storage() {
  const store = {};
  return {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
}

// The panel and the diff, one store, one Herdr host. The `run` of the host is the app's: a
// mod command reaches the copies that are shown, and the diff is the one that listens.
function pair(t, name) {
  const { root, exec, git, put } = repo(t, name);
  const store = {};
  const publications = [];
  let words = 0;
  const cx = makeCx();
  const onScreen = { diff: true };
  let diff = null;
  const shared = (key) => store[key] ?? null;
  const setShared = (key, value) => { store[key] = value; if (key === STATE) publications.push(value); };
  // The app's `run`: the word reaches the mod, shown or not. What the pane does with it is
  // the pane's own business.
  const run = (command) => { if (command === "git-diff.refresh" && diff) { words += 1; diff.command("refresh", cx); } };
  const guard = functionsFrom(new URL("../git-panel-gpt/git-guard.js", import.meta.url), { exec }, ["probe", "guard", "guarded"]);
  // The panel's own operations: a test can make the probe fail, the way an unreachable
  // machine makes it fail.
  const ops = { probe: guard.probe, below: async () => [], around: async () => [], waiting: () => false, take: () => null };
  const common = {
    exec, shared, setShared, run, localStorage: storage(), gitShared,
    checking: () => false, props: () => ({ tab: "t1" }), settings: () => ({}),
    theme: () => ({ background: "#000", foreground: "#fff", border: "#333", muted: "#888", dim: "#666", surface: "#111", raised: "#222", accent: "#09f", hover: "#333", selected: "#444", ansi1: "#f00", ansi2: "#0f0", ansi5: "#f0f", ansi6: "#0ff", blocked: "#aa0" }),
    // The diff's tab: the one on screen, or a tab in the background.
    spaces: () => (onScreen.diff
      ? [{ active: true, tabs: [{ id: "t1", active: true }] }]
      : [{ active: true, tabs: [{ id: "t1", active: false }] }]),
    panes: () => [], focused: () => null, openOverlay: () => {}, nextCommand: () => new Promise(() => {}),
    window: () => ({ active: true }), appHome: () => "/tmp",
    readTextFile: async (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
    // No watch in a test: the folder is read when the test says so.
    watchFolder: () => { const p = Promise.reject(new Error("no watch in a test")); p.cancel = () => {}; return p; },
    div: chain, svg: chain, v_flex: chain, h_flex: chain, PathBuilder: class {},
    Scrollbar: { vertical: () => chain() }, v_virtual_list: () => chain(),
    VirtualListScrollHandle: { new: () => ({ scroll_to_item() {}, offset() { return { y: 0 }; } }) },
  };

  const panel = view(new URL("../git-panel-gpt/main.js", import.meta.url), {
    ...common,
    ops,
    git: gitParsers, lanes, TOP, MID,
    hub: { mergedOfBranch: async () => { throw new Error("no GitHub in a test"); }, mergedOf: () => null },
    chat: {}, browser: {}, write: { writer: () => ({ id: "fixture" }) }, checkout: {}, links: {},
    Menu: class {}, any: () => false, height: () => 0, Naming: class {}, BranchPicker: class {},
    missingUpstreamBadge: () => null, Confirm: class {}, Failure: class {},
    TextareaState: class {}, Textarea: {},
  });
  Object.assign(panel, {
    pin: { cwd: root, on: null }, input: { value: () => "", set_value: () => {} }, drafts: new Map(),
    pending: {}, bad: new Set(), choice: {}, watch() {}, survey() {}, load() {},
  });

  diff = view(new URL("./main.js", import.meta.url), {
    ...common,
    diff: diffMod, review, syntax, wrap,
    guard: guard.guard, guarded: guard.guarded, probe: guard.probe,
    FilePicker: class { init() {} render() { return null; } },
    ReviewNotes: class { init() {} render() { return null; } },
    FILE_PICK: "git-diff.file-pick",
  });
  Object.assign(diff, {
    tab: "t1", pending: {}, handle: { focus() {} }, scroll: { scroll_to_item() {}, offset() { return { y: 0 }; } },
    seen: 0, req: null, groups: [], cur: null, doc: null, whole: false, mode: "auto", wrap: false,
    viewed: {}, loaded: false, listing: false, relist: false, cost: 0, listedAt: 0,
    scope: "auto", range: null, error: null, actionError: null, size: { width: 1200, height: 800 },
    reviewState: null, reviewKey: null, hunkBusy: null, gapBusy: null, want: {},
    publication: "", accepted: null, updating: false,
  });

  // How many times the diff read the files: what the tests count.
  const read = diff.read.bind(diff);
  let reads = 0;
  diff.read = (...args) => { reads += 1; return read(...args); };

  return { panel, diff, cx, settle: () => cx.settle(), store, publications, root, exec, git, put, onScreen, ops, probe: guard.probe, reads: () => reads, words: () => words };
}

// The arrays of the mod are of the mod's own world: they are copied before they are compared.
const paths = (diff) => Array.from(diff.all().map((f) => f.path)).sort();
const counts = (diff, path) => { const f = diff.all().find((x) => x.path === path); return f ? [f.add, f.del] : null; };

test("a publication of the panel updates the open diff: a changed file, a new file, a removed one", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put } = pair(t, "git-diff-publication");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");

  // The panel reads the repository and publishes what it found.
  panel.refresh(cx);
  await settle();
  assert.ok(store[STATE], "the panel published its state");
  assert.equal(store[STATE].available, true);

  // The diff is opened on the working tree: nothing is changed yet.
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  assert.deepEqual(paths(diff), [], "a clean checkout has no files to show");

  // A file changes. The panel reads again, publishes, and the diff reads the files again.
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the changed file is in the list");
  assert.deepEqual(counts(diff, "a.txt"), [1, 1], "the counts are the ones of the panel's publication");
  assert.ok(diff.doc, "the diff of the file is drawn");
  assert.ok(diff.doc.hunks.length, "the diff has what changed");

  // The file changes again: the diff follows without a new request.
  put("a.txt", "two\nthree\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(counts(diff, "a.txt"), [2, 1], "the counts are the new ones");

  // A file is added: it is in the list, and it is shown as a new file.
  put("b.txt", "new\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt", "b.txt"], "the new file is in the list");
  assert.equal(diff.all().find((f) => f.path === "b.txt").mark, "U", "a file git does not have yet is marked as such");

  // A file is removed and the removal is committed: it is gone from the list.
  git("checkout", "--", "a.txt");
  git("rm", "-q", "a.txt");
  git("commit", "-m", "Second");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["b.txt"], "the removed file is gone from the list");
});

test("a publication that comes while the files are read is read once more, and once more only", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put, reads } = pair(t, "git-diff-publication-relist");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();

  // The diff is opened: the files are being read.
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  const before = reads();
  // Two publications arrive while that read is running.
  panel.publishState();
  panel.publishState();
  await settle();
  assert.equal(reads() - before, 1, "the read that was running, and one more");
  assert.equal(reads(), 2, "and not one more for every publication");
  assert.equal(diff.relist, false, "nothing is left to read again");
});

test("a publication on another machine updates the open diff", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put } = pair(t, "git-diff-publication-remote");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  // The panel reads the repository on another machine.
  panel.pin = { cwd: root, on: "box" };
  panel.refresh(cx);
  await settle();
  assert.equal(store[STATE].on, "box", "the publication is about the other machine");

  diff.take({ root, on: "box", source: { kind: "work" } }, cx);
  await settle();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the diff of the other machine followed the publication");
  assert.deepEqual(counts(diff, "a.txt"), [1, 1]);
});

test("loading, an error and nothing at all leave no old data as current", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put, exec } = pair(t, "git-diff-publication-states");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the file is there");

  // The panel reads the same checkout again: what is shown is marked as not current.
  panel.publishState({ loading: true });
  await settle();
  assert.equal(diff.updating, true, "what is shown is not current any more");

  // The read works: the files are there, and they are current again.
  panel.publishState();
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the files are back");
  assert.equal(diff.updating, false, "and they are current again");

  // The panel reads the same checkout again: what is shown is marked as not current.
  panel.publishState({ loading: true });
  await settle();
  assert.equal(diff.updating, true, "what is shown is not current any more");

  // The read fails: the files are gone, and the pane says why.
  panel.publishState({ error: "git status failed" });
  await settle();
  assert.deepEqual(paths(diff), [], "the old files are not shown as current");
  assert.equal(diff.error, "git status failed", "the pane says what went wrong");
  assert.equal(diff.updating, false);

  // The read works again: the files are there.
  panel.publishState();
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the files are back");
  assert.equal(diff.updating, false);

  // There is no repository at all: nothing is shown.
  panel.publishUnavailable();
  await settle();
  assert.deepEqual(paths(diff), [], "nothing is shown");
  assert.equal(diff.updating, false);
  assert.match(String(diff.error ?? ""), /no repository/i);
});

test("a checkout that changes does not show the files of the repository before it", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put } = pair(t, "git-diff-publication-checkout");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the file of this checkout is in the list");

  // The panel is pointed at another repository: it publishes that one.
  const other = repo(t, "git-diff-publication-checkout-other");
  other.put("b.txt", "other\n");
  other.git("add", "-A");
  other.git("commit", "-m", "Other");
  panel.pin = { cwd: other.root, on: null };
  panel.refresh(cx);
  await settle();
  assert.notEqual(store[STATE]?.identity?.root, root, "the panel publishes the other checkout");
  assert.deepEqual(paths(diff), [], "the files of the checkout before it are not shown");
});

test("a context that changes and a probe that fails takes the files of the checkout before away", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put, ops } = pair(t, "git-diff-publication-probe-failure");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the file of this checkout is in the list");

  // Another context, and the probe of it fails: the machine is not there.
  const other = repo(t, "git-diff-publication-probe-failure-other");
  panel.pin = { cwd: other.root, on: null };
  ops.probe = async () => { throw new Error("ssh: connect to host box: Connection refused"); };
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), [], "the files of the checkout before are gone");
  assert.match(String(diff.error ?? ""), /Connection refused/, "the pane says what went wrong");
  assert.equal(store[STATE].available, false, "the panel published that it has nothing to show");
  assert.equal(store[STATE].identity, null, "and no identity of the checkout before");
});

test("a context with no folder takes the files of the checkout before away", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put } = pair(t, "git-diff-publication-no-folder");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the file of this checkout is in the list");

  // There is no folder any more: the panel has nothing to read.
  panel.pin = { cwd: null, on: null };
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), [], "the files of the checkout before are gone");
  assert.equal(store[STATE].available, false, "the panel published that it has nothing to show");
  assert.equal(store[STATE].identity, null, "and no identity of the checkout before");
});

test("a context that comes back shows its own files, not the snapshot of the one before", async (t) => {
  const { panel, diff, cx, settle, store, root, git, put, ops, probe } = pair(t, "git-diff-publication-recovery");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), ["a.txt"], "the file of this checkout is in the list");

  // Another context, and the probe of it fails.
  const other = repo(t, "git-diff-publication-recovery-other");
  other.put("b.txt", "other\n");
  other.git("add", "-A");
  other.git("commit", "-m", "Other");
  other.put("b.txt", "other\nchanged\n");
  panel.pin = { cwd: other.root, on: null };
  ops.probe = async () => { throw new Error("ssh: connect to host box: Connection refused"); };
  panel.refresh(cx);
  await settle();
  assert.deepEqual(paths(diff), [], "the files of the checkout before are gone");

  // The machine is there again: the panel reads the other checkout.
  ops.probe = probe;
  panel.refresh(cx);
  await settle();
  assert.equal(store[STATE].identity?.root, other.root, "the panel published the other checkout");

  // The diff is pointed at the other checkout, as the panel asks it when a file is chosen.
  diff.take({ root: other.root, on: null, source: { kind: "work" } }, cx);
  await settle();
  assert.deepEqual(paths(diff), ["b.txt"], "the files of the other checkout are in the list");
});

test("a hidden diff reads nothing, and takes the state up when it is shown again", async (t) => {
  const { panel, diff, cx, settle, root, git, put, onScreen, reads, words } = pair(t, "git-diff-publication-hidden");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  diff.take({ root, on: null, source: { kind: "work" } }, cx);
  await settle();

  // The pane is not on screen: the publication is not given to it, and it reads nothing.
  onScreen.diff = false;
  const before = reads();
  const said = words();
  put("a.txt", "two\n");
  panel.refresh(cx);
  await settle();
  assert.ok(words() > said, "the word of the panel reached the pane");
  assert.equal(reads(), before, "a hidden diff reads nothing");

  // The pane is on screen again: it takes the state up, without a new request.
  onScreen.diff = true;
  diff.render(cx);
  await settle();
  assert.deepEqual(counts(diff, "a.txt"), [1, 1], "the state of the panel is current");
});

test("the panel publishes a new epoch with its generations at one", async (t) => {
  const { panel, cx, settle, store, publications, root, git, put } = pair(t, "git-diff-publication-epoch");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  panel.refresh(cx);
  await settle();
  const first = publications[0];
  assert.equal(first.generation, 1, "the first publication of a checkout starts at one");
  const second = publications[publications.length - 1];
  assert.equal(second.epoch, first.epoch, "the same checkout keeps its epoch");
  assert.equal(second.generation, first.generation + 1, "and its generation grows");

  panel.publishState();
  const third = publications[publications.length - 1];
  assert.equal(third.epoch, second.epoch, "the same checkout keeps its epoch");
  assert.equal(third.generation, second.generation + 1, "and its generation grows");

  // Nothing to show: a new epoch, and its generations start at one again.
  panel.publishUnavailable();
  const fourth = publications[publications.length - 1];
  assert.equal(fourth.available, false);
  assert.equal(fourth.epoch, third.epoch + 1, "a new epoch for the new lifecycle");
  assert.equal(fourth.generation, 1, "the generations of an epoch start at one");
});

test("the panel and the diff name the same event", () => {
  const source = readFileSync(new URL("../git-panel-gpt/main.js", import.meta.url), "utf8");
  assert.match(source, /run\("git-diff\.refresh"\)/, "the panel tells the diff that it published");
  const diff = readFileSync(new URL("./main.js", import.meta.url), "utf8");
  assert.match(diff, /name === "refresh"/, "the diff listens for that word");
});
