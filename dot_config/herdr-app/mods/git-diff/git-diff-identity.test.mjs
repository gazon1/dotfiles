// Real diff read() must capture checkout identity before the shared-state read, and real
// stageHunk() must refuse to apply into a replacement checkout (even when diff/raw is unchanged).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";
import * as gitShared from "../git-panel-gpt/shared-state.js";
import * as gitParsers from "../git-panel-gpt/git.js";

function makeCx() {
  const jobs = [];
  const cx = {
    notify() {},
    spawn(fn) { jobs.push(fn(cx)); },
    sleep(ms = 0) { return new Promise((resolve) => setTimeout(resolve, ms)); },
    timer: { every() {}, after() {} },
    async settle() { while (jobs.length) { const batch = jobs.splice(0); for (const j of batch) await j; } },
  };
  return cx;
}

async function hostFor(execImpl, probeImpl, guardImpl, guardedImpl, extras = {}) {
  const diff = await import(new URL("./diff.js", import.meta.url));
  const sharedStore = {};
  const review = await import(new URL("./review.js", import.meta.url));
  const syntax = await import(new URL("./syntax.js", import.meta.url));
  const wrap = await import(new URL("./wrap.js", import.meta.url));
  return {
    exec: execImpl,
    probe: probeImpl,
    guard: guardImpl,
    guarded: guardedImpl,
    settings: () => ({}),
    props: () => ({ tab: "t1" }),
    checking: () => false,
    spaces: () => [],
    panes: () => [],
    focused: () => null,
    theme: () => ({ background: "#000", foreground: "#fff", border: "#333", muted: "#888", dim: "#666", surface: "#111", raised: "#222", accent: "#09f", hover: "#333", selected: "#444", ansi1: "#f00", ansi2: "#0f0", ansi5: "#f0f", ansi6: "#0ff", blocked: "#aa0" }),
    readTextFile: async () => null,
    watchFolder: () => { const p = Promise.resolve(); p.cancel = () => {}; return p; },
    openOverlay: () => {},
    run: () => {},
    shared: (key) => sharedStore[key] ?? null,
    setShared: (key, value) => { sharedStore[key] = value; },
    nextCommand: () => new Promise(() => {}),
    window: () => ({ active: true }),
    appHome: () => "/tmp",
    localStorage: { _m: {}, getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } },
    // module imports stripped by harness -> provide as host globals
    diff,
    review,
    syntax,
    wrap,
    FilePicker: class { init() {} render() { return null; } },
    ReviewNotes: class { init() {} render() { return null; } },
    FILE_PICK: "git-diff.file-pick",
    v_flex: (...a) => ({ ...a }),
    h_flex: (...a) => ({ ...a }),
    div: (...a) => ({ ...a }),
    svg: (...a) => ({ ...a }),
    Scrollbar: { vertical: () => ({}) },
    v_virtual_list: () => ({}),
    VirtualListScrollHandle: { new: () => ({ scroll_to_item() {}, offset() { return { y: 0 }; } }) },
    TextareaState: class {},
    Textarea: {},
    PathBuilder: class {},
    console,
    gitShared,
    sharedStore,
    ...extras,
  };
}

async function seedSharedState(host, root, exec, gitMod) {
  const { probe } = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec }, ["probe"]);
  const at = await probe(root, null);
  assert.ok(at, "probe must succeed for shared state identity");
  const statusText = exec("git", gitParsers.statusArgs).stdout;
  const st = gitParsers.parseStatus(statusText);
  const unstagedText = exec("git", ["diff", "--numstat", "-z", "--no-renames"]).stdout;
  const stagedText = exec("git", ["diff", "--cached", "--numstat", "-z", "--no-renames"]).stdout;
  const state = {
    on: null,
    root: at.root,
    identity: { root: at.root, dir: at.dir, common: at.common, dirId: at.dirId, commonId: at.commonId, on: null },
    branch: st.branch,
    head: st.oid,
    epoch: 1,
    generation: 1,
    publishedAt: Date.now(),
    status: st,
    refs: null,
    stashes: null,
    numstat: { staged: gitParsers.parseNumstat(stagedText), unstaged: gitParsers.parseNumstat(unstagedText) },
    loading: false,
    error: null,
    available: true,
  };
  host.sharedStore["git-panel-gpt.state"] = state;
}

function gitRun(cwd, env, args) {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function writeFileAt(dir, name, content) {
  const r = spawnSync("sh", ["-c", 'printf "%s" "$2" > "$1"', "sh", join(dir, name), content], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

async function makeView(host) {
  const v = view(new URL("./main.js", import.meta.url), host);
  // Minimal state for read()/open()/stageHunk() without full init() side effects.
  v.tab = "t1";
  v.pending = {};
  v.handle = { focus() {} };
  v.scroll = { scroll_to_item() {}, offset() { return { y: 0 }; } };
  v.seen = 0; v.req = null; v.groups = []; v.cur = null; v.doc = null; v.whole = false;
  v.mode = "auto";
  v.wrap = false;
  v.viewed = {};
  v.loaded = false; v.listing = false; v.relist = false; v.cost = 0; v.listedAt = 0;
  v.scope = "auto"; v.range = null; v.error = null; v.actionError = null;
  v.size = { width: 1200, height: 800 };
  v.reviewState = null; v.reviewKey = null; v.hunkBusy = null; v.gapBusy = null;
  v.want = {};
  return v;
}

function prepareReplacement(t, root, env, head) {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-diff-bare-")));
  const replacement = realpathSync(mkdtempSync(join(tmpdir(), "git-diff-repl-")));
  t.after(() => { rmSync(bare, { recursive: true, force: true }); rmSync(replacement, { recursive: true, force: true }); });
  gitRun(bare, env, ["clone", "--bare", root, bare]);
  gitRun(replacement, env, ["init", "-b", "main"]);
  gitRun(replacement, env, ["remote", "add", "origin", bare]);
  gitRun(replacement, env, ["fetch", "origin"]);
  gitRun(replacement, env, ["reset", "--hard", head]);
  gitRun(replacement, env, ["branch", "-M", "main"]);
  assert.equal(gitRun(replacement, env, ["rev-parse", "HEAD"]), head);
  return replacement;
}

test("real read() captures identity before the shared-state read; real stageHunk() refuses replacement and leaves it untouched", async (t) => {
  const { root, exec, git, put, env } = repo(t, "git-diff-read");
  put("f.txt", "one\n");
  put("g.txt", "alpha\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("branch", "-M", "main");
  put("f.txt", "two\n");   // unstaged change (same diff in replacement)
  put("g.txt", "beta\n");  // second changed file for file-selection retention

  const head = git("rev-parse", "HEAD");
  const replacement = prepareReplacement(t, root, env, head);
  // Same-path replacement gets the same unstaged diff for f.txt so freshness check would pass.
  writeFileAt(replacement, "f.txt", "two\n");
  writeFileAt(replacement, "g.txt", "beta\n");

  let swapped = false;
  let probeCalls = 0;
  let originalIdentity = null;
  let guardProbeSawOriginal = false;
  let guardedCalls = 0;
  let guardedResult = null;
  let sawFreshnessDiff = false;

  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    // probe() uses PROBE script (prints identity lines); guarded() uses GUARDED script (verifies then exec "$@").
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    const isProbe = !isGuarded && script.includes("rev-parse --show-toplevel") && script.includes("common_id=") && script.includes("printf '%s\n' \"$top\"");
    const isFreshnessDiff = command === "git" && Array.isArray(args) && args.includes("diff") && args.includes("--full-index") && args.includes("-U3");

    if (isProbe) {
      probeCalls += 1;
      const r = await exec(command, args, opts);
      if (probeCalls === 1 && r.code === 0) {
        // Cache original identity from the real read() probe.
        const [rroot, dir, common, dirId, commonId] = r.stdout.split("\n");
        originalIdentity = { root: rroot, dir, common, dirId, commonId };
      }
      // The stageHunk() freshness-guard probe (probe #2) must see the original identity so guard() passes.
      // The replacement is already on disk at this point; we fake this probe to simulate the TOCTOU window
      // where guard() verified the original but the guarded mutation will run against the replacement.
      if (probeCalls === 2 && originalIdentity && swapped) {
        guardProbeSawOriginal = true;
        return { code: 0, stdout: [originalIdentity.root, originalIdentity.dir, originalIdentity.common, originalIdentity.dirId, originalIdentity.commonId, ""].join("\n"), stderr: "" };
      }
      return r;
    }

    if (isFreshnessDiff && guardProbeSawOriginal) sawFreshnessDiff = true;

    // Guarded mutation exec runs for real against the on-disk (replacement) checkout.
    // Its internal identity check must reject because replacement has different inode identity.
    if (isGuarded) {
      guardedCalls += 1;
      const r = await exec(command, args, opts);
      guardedResult = r;
      return r;
    }

    return await exec(command, args, opts);
  };

  const guardMod = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec: wrappedExec }, ["probe", "guard", "guarded"]);
  const host = await hostFor(wrappedExec, guardMod.probe, guardMod.guard, guardMod.guarded);
  await seedSharedState(host, root, exec, git);
  const v = await makeView(host);
  v.req = { root, on: null, source: { kind: "work" } };

  const cx = makeCx();
  await v.read(cx, v.req, v.req.source);

  // The shared-state read no longer performs worktree list Git reads; swap after the
  // identity capture, before the staging path.
  rmSync(root, { recursive: true, force: true });
  cpSync(replacement, root, { recursive: true });
  swapped = true;
  assert.ok(v.workHead?.identity, "read() must capture work identity");
  assert.equal(v.workHead.identity.root, root);
  assert.equal(v.workHead.identity.on, null);
  assert.ok(v.workHead.identity.dirId);
  assert.ok(v.workHead.identity.commonId);
  const capturedIdentity = { ...v.workHead.identity };

  // The replacement now at the same path must have a different checkout identity.
  const { probe: realProbe } = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec }, ["probe", "guard"]);
  const replaced = await realProbe(root, null);
  assert.ok(replaced);
  const identityChanged = replaced.dirId !== capturedIdentity.dirId || replaced.commonId !== capturedIdentity.commonId || replaced.dir !== capturedIdentity.dir || replaced.common !== capturedIdentity.common;
  assert.equal(identityChanged, true, "replacement must differ by checkout identity");

  // Open a real file through the real open() path so we get a real doc.stage.
  const fFile = v.all().find((f) => f.path === "f.txt" && f.group === "unstaged");
  assert.ok(fFile, "unstaged f.txt must be listed");
  v.cur = { group: fFile.group, path: fFile.path };
  await v.open(cx, true);
  assert.ok(v.doc, "real open() must build a doc");
  assert.ok(v.doc.stage, "doc must have a staging payload");
  assert.equal(v.doc.stage.staged, false);
  // Same captured checkout identity object must be carried into the staging payload.
  const stageId = v.doc.stage.expect.identity;
  assert.equal(stageId.root, capturedIdentity.root);
  assert.equal(stageId.dir, capturedIdentity.dir);
  assert.equal(stageId.common, capturedIdentity.common);
  assert.equal(stageId.dirId, capturedIdentity.dirId);
  assert.equal(stageId.commonId, capturedIdentity.commonId);
  assert.equal(stageId.on ?? null, capturedIdentity.on ?? null);
  assert.ok(Array.isArray(v.doc.stage.patches) && v.doc.stage.patches.some(Boolean), "real patch must exist");
  const fPatchIndex = v.doc.stage.patches.findIndex(Boolean);
  assert.ok(fPatchIndex >= 0);

  // Identity retention across selecting another file: opening another file keeps the same captured identity.
  const gFile = v.all().find((f) => f.path === "g.txt" && f.group === "unstaged");
  assert.ok(gFile, "unstaged g.txt must be listed");
  v.cur = { group: gFile.group, path: gFile.path };
  await v.open(cx, true);
  assert.ok(v.doc?.stage, "second file doc must have staging payload");
  const gId = v.doc.stage.expect.identity;
  assert.equal(gId.root, capturedIdentity.root, "identity retained across file selection (root)");
  assert.equal(gId.dir, capturedIdentity.dir, "identity retained across file selection (dir)");
  assert.equal(gId.common, capturedIdentity.common, "identity retained across file selection (common)");
  assert.equal(gId.dirId, capturedIdentity.dirId, "identity retained across file selection (dirId)");
  assert.equal(gId.commonId, capturedIdentity.commonId, "identity retained across file selection (commonId)");
  assert.equal(gId.on ?? null, capturedIdentity.on ?? null, "identity retained across file selection (on)");
  // Switch back to f.txt and confirm identity is still retained (doc update / reselect).
  v.cur = { group: fFile.group, path: fFile.path };
  await v.open(cx, true);
  assert.ok(v.doc?.stage);
  const backId = v.doc.stage.expect.identity;
  assert.equal(backId.root, capturedIdentity.root, "identity retained across reselect (root)");
  assert.equal(backId.dir, capturedIdentity.dir, "identity retained across reselect (dir)");
  assert.equal(backId.common, capturedIdentity.common, "identity retained across reselect (common)");
  assert.equal(backId.dirId, capturedIdentity.dirId, "identity retained across reselect (dirId)");
  assert.equal(backId.commonId, capturedIdentity.commonId, "identity retained across reselect (commonId)");
  assert.equal(backId.on ?? null, capturedIdentity.on ?? null, "identity retained across reselect (on)");

  // Real production staging path: call stageHunk() on the real doc.
  // guard() inside stageHunk() sees the original identity (probe #2 faked) so the UX pre-check passes;
  // freshness diff matches; guarded() runs for real against the swapped replacement and must reject.
  const beforeIndex = gitRun(root, env, ["ls-files", "--stage", "--", "f.txt"]);
  const beforeWork = gitRun(root, env, ["status", "--porcelain", "--", "f.txt"]);

  v.stageHunk(v.doc, fPatchIndex, cx);
  await cx.settle();

  // Preliminary guard() probe was invoked and returned the original identity, so the pre-check passed.
  assert.equal(guardProbeSawOriginal, true, "preliminary guard() must see original identity (pre-check passed)");
  assert.ok(probeCalls >= 2, "read probe + stageHunk guard probe must both run");
  assert.equal(sawFreshnessDiff, true, "freshness diff ran, proving preliminary guard() allowed stageHunk to proceed");
  // The authoritative guarded() boundary was actually invoked and rejected the replacement identity.
  assert.equal(guardedCalls, 1, "guarded() mutation boundary must be invoked exactly once");
  assert.ok(guardedResult, "guarded() result captured");
  assert.notEqual(guardedResult.code, 0);
  assert.match(String(guardedResult.stderr || ""), /no longer the same Git checkout/);
  // User-visible error surfaced by stageHunk().
  assert.match(v.actionError ?? "", /no longer the same Git checkout/);

  const afterIndex = gitRun(root, env, ["ls-files", "--stage", "--", "f.txt"]);
  const afterWork = gitRun(root, env, ["status", "--porcelain", "--", "f.txt"]);
  assert.equal(afterIndex, beforeIndex, "replacement index must be untouched");
  assert.equal(afterWork, beforeWork, "replacement worktree status must be untouched");
  // Explicitly confirm f.txt was not staged in the replacement.
  const staged = gitRun(root, env, ["diff", "--cached", "--name-only", "--", "f.txt"]);
  assert.equal(staged.trim(), "", "f.txt must not be staged in replacement");
});

test("branch race on staging: real stageHunk() refuses after branch switched post-precheck (same HEAD/content), index unchanged", async (t) => {
  const { root, exec, git, put, env } = repo(t, "git-diff-branch-race");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("branch", "-M", "main");
  put("f.txt", "two\n");
  const head = git("rev-parse", "HEAD");
  git("branch", "other", head);

  let guardedCalls = 0;
  let guardProbeCalls = 0;
  let sawFreshnessDiff = false;
  let precheckBranchFaked = false;
  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    const isProbe = !isGuarded && script.includes("rev-parse --show-toplevel") && script.includes("common_id=") && script.includes("printf '%s\n' \"$top\"");
    const isSymbolicRef = command === "git" && Array.isArray(args) && args.includes("symbolic-ref") && args.includes("HEAD");
    const isFreshnessDiff = command === "git" && Array.isArray(args) && args.includes("diff") && args.includes("--full-index") && args.includes("-U3");

    if (isProbe) { guardProbeCalls += 1; return await exec(command, args, opts); }
    // Pre-check (guard()) reads branch before guarded() runs: fake "main" so pre-check passes.
    if (isSymbolicRef && guardedCalls === 0 && guardProbeCalls >= 2) {
      precheckBranchFaked = true;
      return { code: 0, stdout: "refs/heads/main\n", stderr: "" };
    }
    if (isFreshnessDiff && precheckBranchFaked) sawFreshnessDiff = true;
    if (isGuarded) { guardedCalls += 1; return await exec(command, args, opts); }
    return await exec(command, args, opts);
  };

  const guardMod = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec: wrappedExec }, ["probe", "guard", "guarded"]);
  const host = await hostFor(wrappedExec, guardMod.probe, guardMod.guard, guardMod.guarded);
  await seedSharedState(host, root, exec, git);
  const v = await makeView(host);
  v.req = { root, on: null, source: { kind: "work" } };
  const cx = makeCx();
  await v.read(cx, v.req, v.req.source);

  // Real open() builds real staging payload for original branch.
  const fFile = v.all().find((f) => f.path === "f.txt" && f.group === "unstaged");
  assert.ok(fFile);
  v.cur = { group: fFile.group, path: fFile.path };
  await v.open(cx, true);
  assert.ok(v.doc?.stage);
  const idx = v.doc.stage.patches.findIndex(Boolean);
  assert.ok(idx >= 0);
  assert.equal(v.doc.stage.expect.branch, "main");

  // Switch actual branch on disk (same HEAD/content) after pre-check will be faked.
  git("switch", "other");
  assert.equal(git("symbolic-ref", "--short", "HEAD"), "other");
  assert.equal(git("rev-parse", "HEAD"), head);

  const beforeIndex = gitRun(root, env, ["ls-files", "--stage", "--", "f.txt"]);
  const beforeWork = gitRun(root, env, ["status", "--porcelain", "--", "f.txt"]);
  v.stageHunk(v.doc, idx, cx);
  await cx.settle();

  assert.equal(precheckBranchFaked, true, "pre-check must observe stale original branch");
  assert.equal(sawFreshnessDiff, true, "pre-check passed so freshness diff ran");
  assert.equal(guardedCalls, 1, "guarded() must be authoritative boundary");
  assert.match(v.actionError ?? "", /The branch changed|no longer the same Git checkout/);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "other");
  assert.equal(gitRun(root, env, ["ls-files", "--stage", "--", "f.txt"]), beforeIndex, "index unchanged");
  assert.equal(gitRun(root, env, ["status", "--porcelain", "--", "f.txt"]), beforeWork, "worktree unchanged");
  assert.equal(gitRun(root, env, ["diff", "--cached", "--name-only", "--", "f.txt"]).trim(), "", "f.txt not staged");
});

test("real read() keeps staging fail-closed when remote probe fails and never falls back to local target", async (t) => {
  const { root, exec, git, put } = repo(t, "git-diff-remote");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("branch", "-M", "main");
  put("f.txt", "two\n");

  const on = "ssh://remote-host";
  const calls = [];
  const wrappedExec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    const isProbe = command === "sh" && Array.isArray(args) && String(args[1]).includes("rev-parse --show-toplevel");
    if (isProbe) return { code: 255, stdout: "", stderr: "ssh: connect to host remote-host: Connection refused" };
    // Any non-probe command would be a fallback/leak; keep none.
    return { code: 0, stdout: "", stderr: "" };
  };

  const guardMod = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec: wrappedExec }, ["probe", "guard", "guarded"]);
  const host = await hostFor(wrappedExec, guardMod.probe, guardMod.guard, guardMod.guarded);
  const v = await makeView(host);
  v.req = { root, on, source: { kind: "work" } };

  const cx = makeCx();
  await v.read(cx, v.req, v.req.source);

  // No staging identity when probe fails.
  assert.ok(v.workHead);
  assert.equal(v.workHead.identity, undefined);

  // No local fallback: every attempted call stayed on the selected remote target.
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.equal(c.on, on, `call leaked off remote target / fallback: ${JSON.stringify(c)}`);
  }
  // No mutation command was attempted.
  assert.equal(calls.some((c) => c.command === "git" && (c.args.includes("apply") || c.args.includes("add") || c.args.includes("commit"))), false);
});

test("remote probe error does not leak a mutation and preserves target on guarded staging path", async () => {
  const on = "ssh://remote-host";
  const calls = [];
  const exec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    if (command === "sh" && Array.isArray(args) && String(args[1]).includes("rev-parse --show-toplevel")) {
      return { code: 255, stdout: "", stderr: "ssh: connect to host remote-host: Connection refused" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { guarded } = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec }, ["guard", "guarded"]);
  // A guarded mutation must fail closed on remote probe failure and never run locally.
  const result = await guarded("/remote/repo", on, {
    identity: { root: "/remote/repo", dir: "/remote/repo/.git", common: "/remote/repo/.git", dirId: "1:2", commonId: "1:3", on },
  }, true, "git", ["--literal-pathspecs", "add", "-A", "--", "f.txt"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr || "", /no longer the same Git checkout|Could not|ssh|fatal/i);
  // Probe/mutation boundary ran on the selected remote target only; no local fallback.
  assert.ok(calls.length >= 1, "guarded probe must be attempted");
  for (const c of calls) {
    assert.equal(c.on, on, `call leaked off remote target / local fallback: ${JSON.stringify(c)}`);
    assert.notEqual(c.on, null);
  }
  assert.equal(calls.some((c) => c.command === "git" && c.args.includes("add")), false);
});

test("saved/current execution target mismatch blocks guarded mutation (no local fallback)", async () => {
  const calls = [];
  const exec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    return { code: 0, stdout: "", stderr: "" };
  };
  const { guarded } = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec }, ["guard", "guarded"]);
  // Request is for remote-a, but identity was captured for remote-b.
  const result = await guarded("/remote/repo", "ssh://remote-a", {
    identity: { root: "/remote/repo", dir: "/remote/repo/.git", common: "/remote/repo/.git", dirId: "1:2", commonId: "1:3", on: "ssh://remote-b" },
  }, true, "git", ["--literal-pathspecs", "add", "-A", "--", "f.txt"]);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr || "", /no longer the same Git checkout/);
  assert.equal(calls.length, 0, "mismatched target must be rejected before any exec");
});
