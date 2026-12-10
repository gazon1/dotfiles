// The contract the guard keeps: a write only happens in the checkout, on the branch and on the
// refs that were on the screen when it was asked for, and only when the checkout identity
// (root, per-worktree Git dir, common Git dir, execution target) is still the same one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";

const source = name => new URL(`./${name}.js`, import.meta.url);

async function fixture(t) {
  const { root, exec, git, put, env } = repo(t, "git-panel-guard");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  const { guard, probe } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe"]);
  const at = args => exec("git", args, { cwd: root });
  const head = git("rev-parse", "HEAD");
  const p = await probe(root, null);
  const identity = { root: p.root, dir: p.dir, common: p.common, dirId: p.dirId ?? null, commonId: p.commonId ?? null, on: null };
  const expect = { branch: "main", refs: [["HEAD", head]], identity };
  return { root, exec, git, put, env, guard, probe, at, expect, head, identity };
}

function gitRun(cwd, env, args) {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function fixedEnv(env) {
  return {
    ...env,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_DATE: "Thu, 1 Jan 2026 00:00:00 +0000",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_DATE: "Thu, 1 Jan 2026 00:00:00 +0000",
  };
}

test("a checkout that is gone refuses a write", async (t) => {
  const { root, guard, probe, at, expect } = await fixture(t);
  rmSync(root, { recursive: true, force: true });
  assert.equal(await probe(root, null), null);
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a path that is no longer a Git checkout refuses a write", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  rmSync(join(root, ".git"), { recursive: true, force: true });
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a checkout replaced at the same path within the same second is a different checkout", async (t) => {
  const { root, exec, guard, at, expect } = await fixture(t);
  // The filesystem can hand the same inode to the directory that replaces the old one, and
  // the birth time of a directory has the resolution of the filesystem: whole seconds are not
  // enough to tell the two apart. The identity must still be a different one.
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  exec("git", ["init", "-b", "main"], { cwd: root });
  exec("git", ["commit", "--allow-empty", "-m", "Another repository"], { cwd: root });
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a checkout that was replaced by another repository refuses a write", async (t) => {
  const { root, exec, guard, at, expect } = await fixture(t);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  exec("git", ["init", "-b", "main"], { cwd: root });
  exec("git", ["commit", "--allow-empty", "-m", "Another repository"], { cwd: root });
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a same-path replacement repository with the same branch and same commit SHA is rejected", async (t) => {
  const { root, env, guard, at, expect, head } = await fixture(t);
  const before = { head, branch: "main" };
  // Make a bare clone to preserve the exact commit object (same SHA), then replace root with a different repo.
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-bare-")));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  gitRun(bare, env, ["clone", "--bare", root, bare]);

  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  gitRun(root, env, ["init", "-b", "main"]);
  gitRun(root, env, ["remote", "add", "origin", bare]);
  gitRun(root, env, ["fetch", "origin"]);
  gitRun(root, env, ["reset", "--hard", before.head]);
  gitRun(root, env, ["branch", "-M", "main"]);
  // Make the worktree clean and on the same branch/SHA as before.
  const afterHead = gitRun(root, env, ["rev-parse", "HEAD"]);
  assert.equal(afterHead, before.head);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), before.branch);

  // The guard must reject because the checkout identity (Git dir/common dir) changed.
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
  // Rejected write must leave the replacement checkout unchanged.
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), before.head);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});

test("a replacement linked worktree with same visible root/ref but different Git dir is rejected", async (t) => {
  const { root, env, guard, at, expect, head } = await fixture(t);
  // Replace the checkout path with a linked worktree from a DIFFERENT repository.
  // The linked worktree has the same visible root path and same branch+commit SHA,
  // but a different per-worktree Git directory (and different common dir).
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-bare-")));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  gitRun(bare, env, ["clone", "--bare", root, bare]);

  const other = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-other-")));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  gitRun(other, env, ["init", "-b", "base"]);
  gitRun(other, env, ["remote", "add", "origin", bare]);
  gitRun(other, env, ["fetch", "origin"]);
  gitRun(other, env, ["reset", "--hard", head]);
  assert.equal(gitRun(other, env, ["rev-parse", "HEAD"]), head);

  rmSync(root, { recursive: true, force: true });
  // Create a linked worktree at the same visible path from the other repo.
  gitRun(other, env, ["worktree", "add", "-B", "main", root, head]);
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), head);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "main");

  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
  // Rejected write must leave the linked worktree unchanged.
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), head);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "main");
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});

test("a changed common Git directory is rejected", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, common: expect.identity.common + "-other" } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});

test("a branch that changed refuses a write", async (t) => {
  const { root, git, guard, at, expect } = await fixture(t);
  git("checkout", "-b", "other");
  assert.match(await guard(root, null, at, expect), /branch changed/);
});

test("a ref that moved refuses a write", async (t) => {
  const { root, git, guard, at, expect } = await fixture(t);
  git("commit", "--allow-empty", "-m", "Second");
  assert.match(await guard(root, null, at, expect), /HEAD is not what it was/);
});

test("a detached HEAD is a branch of its own", async (t) => {
  const { root, git, guard, at, identity } = await fixture(t);
  git("checkout", "--detach");
  assert.equal(await guard(root, null, at, { branch: null, identity }), null);
  assert.match(await guard(root, null, at, { branch: "main", identity }), /branch changed/);
});

const UNDER_WAY = {
  "MERGE_HEAD": /Merge in progress/,
  "CHERRY_PICK_HEAD": /Cherry-pick in progress/,
  "REVERT_HEAD": /Revert in progress/,
  "BISECT_LOG": /Bisect in progress/,
};

for (const [file, said] of Object.entries(UNDER_WAY)) {
  test(`${file} under way refuses a write`, async (t) => {
    const { root, guard, at, expect } = await fixture(t);
    writeFileSync(join(root, ".git", file), "");
    assert.match(await guard(root, null, at, expect), said);
  });
}

for (const folder of ["rebase-merge", "rebase-apply"]) {
  test(`${folder} under way refuses a write`, async (t) => {
    const { root, guard, at, expect } = await fixture(t);
    mkdirSync(join(root, ".git", folder));
    assert.match(await guard(root, null, at, expect), /Rebase in progress/);
  });
}

test("a read is not refused by an operation under way", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  writeFileSync(join(root, ".git", "MERGE_HEAD"), "");
  assert.equal(await guard(root, null, at, expect, false), null);
});

test("a missing identity refuses a write", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const noId = { ...expect, identity: undefined };
  assert.match(await guard(root, null, at, noId), /no longer the same Git checkout/);
});

test("a missing dirId in identity refuses a write (no weakening when filesystem identity is unavailable)", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, dirId: null } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});

test("a missing commonId in identity refuses a write (no weakening when filesystem identity is unavailable)", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, commonId: null } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});

test("an unreadable filesystem identity from probe refuses a write (fail closed)", async () => {
  // Simulate stat not available / failing: probe script returns empty dirId/commonId.
  const fakeProbeOut = ["/repo", "/repo/.git", "/repo/.git", "", ""].join("\n") + "\n";
  const exec = async () => ({ code: 0, stdout: fakeProbeOut, stderr: "" });
  const { guard } = functionsFrom(source("git-guard"), { exec }, ["guard"]);
  const git = async () => ({ code: 0, stdout: "", stderr: "" });
  const identity = { root: "/repo", dir: "/repo/.git", common: "/repo/.git", dirId: "1:2", commonId: "1:3", on: null };
  const expect = { branch: null, refs: [], identity };
  assert.match(await guard("/repo", null, git, expect), /no longer the same Git checkout/);
});

test("a mismatched dirId refuses a write", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, dirId: "999:999" } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});

test("a mismatched commonId refuses a write", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, commonId: "999:999" } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});

test("probe failure refuses a write (fail closed)", async () => {
  const exec = async () => ({ code: 1, stdout: "", stderr: "fatal: permission denied" });
  const { guard } = functionsFrom(source("git-guard"), { exec }, ["guard"]);
  const git = async () => ({ code: 0, stdout: "", stderr: "" });
  const identity = { root: "/repo", dir: "/repo/.git", common: "/repo/.git", dirId: "1:2", commonId: "1:3", on: null };
  const expect = { branch: null, refs: [], identity };
  assert.match(await guard("/repo", null, git, expect), /no longer the same Git checkout/);
});

test("a missing execution target refuses a write", async (t) => {
  const { root, guard, at, expect } = await fixture(t);
  const bad = { ...expect, identity: { ...expect.identity, on: "remote" } };
  assert.match(await guard(root, null, at, bad), /no longer the same Git checkout/);
});


test("a same-path same-SHA replacement is rejected by perform() and leaves refs/index/worktree unchanged", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  // Replace with a different repo that has the same branch name and same commit SHA.
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-bare-")));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  gitRun(bare, env, ["clone", "--bare", root, bare]);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  gitRun(root, env, ["init", "-b", "main"]);
  gitRun(root, env, ["remote", "add", "origin", bare]);
  gitRun(root, env, ["fetch", "origin"]);
  gitRun(root, env, ["reset", "--hard", head]);
  gitRun(root, env, ["branch", "-M", "main"]);
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), head);

  const statusBefore = gitRun(root, env, ["status", "--porcelain=v2", "-z"]);
  const indexBefore = gitRun(root, env, ["ls-files", "--stage"]);
  const headBefore = gitRun(root, env, ["rev-parse", "HEAD"]);

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  // Stale request targets the original checkout identity (dir/common/dirId/commonId differ now).
  const result = await perform({
    op: "stage",
    root,
    on: null,
    paths: ["f.txt"],
    expect: { branch: "main", refs: [["HEAD", head]], identity },
  });
  assert.match(result.error ?? "", /no longer the same Git checkout/);
  // Replacement checkout is unchanged by the rejected write.
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), headBefore);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "main");
  assert.equal(gitRun(root, env, ["status", "--porcelain=v2", "-z"]), statusBefore);
  assert.equal(gitRun(root, env, ["ls-files", "--stage"]), indexBefore);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});



test("replacement after guard() passes but before guarded() mutation is blocked (no JS-level TOCTOU leak)", async (t) => {
  const { root, env, exec, head, identity } = await fixture(t);
  // Prepare a same-path replacement repo (same branch+same SHA) swapped in after guard()'s probe
  // succeeds but before the actual mutation command runs. The mutation must NOT land in replacement.
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-bare-")));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  gitRun(bare, env, ["clone", "--bare", root, bare]);

  const replacement = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-repl-")));
  t.after(() => rmSync(replacement, { recursive: true, force: true }));
  gitRun(replacement, env, ["init", "-b", "main"]);
  gitRun(replacement, env, ["remote", "add", "origin", bare]);
  gitRun(replacement, env, ["fetch", "origin"]);
  gitRun(replacement, env, ["reset", "--hard", head]);
  gitRun(replacement, env, ["branch", "-M", "main"]);
  assert.equal(gitRun(replacement, env, ["rev-parse", "HEAD"]), head);

  const tagName = "toctou-probe-tag";
  const expect = { branch: "main", refs: [["HEAD", head]], identity };
  const { cpSync } = await import("node:fs");

  let probeCount = 0;
  let swapped = false;
  const racingExec = (command, args, opts) => {
    const isProbe = command === "sh" && Array.isArray(args) && args[0] === "-c" && String(args[1]).includes("rev-parse --show-toplevel");
    if (isProbe) {
      probeCount += 1;
      const r = exec(command, args, opts);
      // Swap AFTER guard()'s probe returns (guard saw original identity) but before guarded() mutation exec.
      // guarded() performs its own identity check inside the same shell exec as the mutation, so it must reject.
      if (probeCount === 1 && !swapped) {
        rmSync(root, { recursive: true, force: true });
        cpSync(replacement, root, { recursive: true });
        swapped = true;
      }
      return r;
    }
    return exec(command, args, opts);
  };

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec: racingExec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec: racingExec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({ op: "tag", root, on: null, name: tagName, at: head, expect });

  assert.equal(swapped, true, "test setup must swap after guard probe");
  assert.equal(gitRun(root, env, ["rev-parse", "HEAD"]), head);
  const tagInReplacement = gitRun(root, env, ["tag", "-l", tagName]);
  // The mutation must not land in the replacement checkout.
  assert.equal(tagInReplacement, "", "guarded() mutation must not run in replacement checkout");
  assert.match(result.error ?? "", /no longer the same Git checkout|could not|failed|not/i);
});

test("remote probe failure refuses mutation and never falls back to local execution", async () => {
  const on = "ssh://remote-host";
  const calls = [];
  const exec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    // Simulate remote probe failure (e.g. unreachable / permission / transient).
    if (command === "sh" && Array.isArray(args) && String(args[1]).includes("rev-parse --show-toplevel")) {
      return { code: 255, stdout: "", stderr: "ssh: connect to host remote-host: Connection refused" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const identity = { root: "/remote/repo", dir: "/remote/repo/.git", common: "/remote/repo/.git", dirId: "10:20", commonId: "10:30", on };
  const result = await perform({
    op: "tag",
    root: "/remote/repo",
    on,
    name: "v1",
    at: "deadbeef",
    expect: { branch: "main", refs: [["HEAD", "deadbeef"]], identity },
  });

  assert.match(result.error ?? "", /no longer the same Git checkout/);
  // Probe was attempted on the selected remote target.
  const probeCalls = calls.filter((c) => c.command === "sh" && c.args.some((a) => String(a).includes("rev-parse --show-toplevel")));
  assert.ok(probeCalls.length >= 1, "remote probe must be attempted");
  for (const c of probeCalls) assert.equal(c.on, on, "probe must use the selected remote target");
  // No mutation command should have been attempted.
  assert.equal(calls.some((c) => c.command === "git" && c.args.includes("tag")), false, "mutation must not run after remote probe failure");
  assert.equal(calls.some((c) => c.command === "env"), false, "no network mutation must run after remote probe failure");
  assert.equal(calls.some((c) => c.command === "sh" && c.args.some((a) => String(a).includes('exec "$@"'))), false, "guarded mutation exec must not run after remote probe failure");
  // Every call must preserve the selected remote target; no local fallback (on null/undefined).
  assert.ok(calls.length > 0, "probe should have been attempted");
  for (const c of calls) {
    assert.equal(c.on, on, `call leaked off remote target / local fallback: ${JSON.stringify(c)}`);
    assert.notEqual(c.on, null, "must not fall back to local");
  }
});

test("remote mutation uses same execution target for probe and guarded mutation; saved/current on mismatch blocks write", async () => {
  const on = "ssh://remote-host";
  const calls = [];
  const exec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    // Probe succeeds on remote target with matching identity.
    if (command === "sh" && Array.isArray(args) && String(args[1]).includes("rev-parse --show-toplevel")) {
      return { code: 0, stdout: ["/remote/repo", "/remote/repo/.git", "/remote/repo/.git", "10:20", "10:30", ""].join("\n"), stderr: "" };
    }
    // Guarded mutation script runs on remote target and succeeds.
    if (command === "sh" && Array.isArray(args) && String(args[1]).includes('exec "$@"')) {
      return { code: 0, stdout: "", stderr: "" };
    }
    // ref reads for guard() happen on the same target.
    if (command === "git") {
      if (args.includes("symbolic-ref")) return { code: 0, stdout: "refs/heads/main\n", stderr: "" };
      if (args.includes("rev-parse")) return { code: 0, stdout: "deadbeef\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const identity = { root: "/remote/repo", dir: "/remote/repo/.git", common: "/remote/repo/.git", dirId: "10:20", commonId: "10:30", on };
  const result = await perform({
    op: "tag",
    root: "/remote/repo",
    on,
    name: "v1",
    at: "deadbeef",
    expect: { branch: "main", refs: [["HEAD", "deadbeef"]], identity },
  });

  assert.equal(result.error, undefined);
  assert.equal("note" in result, false);
  const probeCalls = calls.filter((c) => c.command === "sh" && c.args.some((a) => String(a).includes("rev-parse --show-toplevel")));
  const guardedCalls = calls.filter((c) => c.command === "sh" && c.args.some((a) => String(a).includes('exec "$@"')));
  assert.ok(probeCalls.length >= 1, "probe must run");
  assert.ok(guardedCalls.length >= 1, "guarded mutation must run");
  for (const c of [...probeCalls, ...guardedCalls]) assert.equal(c.on, on, "probe/mutation must use the same remote target");
  // Every call in the operation uses the same execution target; no local fallback.
  for (const c of calls) {
    assert.equal(c.on, on, `call used wrong execution target: ${JSON.stringify(c)}`);
  }

  // Saved/current on mismatch blocks write (request targets remote-a, identity saved for remote-b).
  const mismatchCalls = [];
  const execMismatch = async (command, args, opts = {}) => {
    mismatchCalls.push({ command, args: [...args], on: opts.on ?? null });
    return { code: 0, stdout: "", stderr: "" };
  };
  const { guard: guard2, probe: probe2, guarded: guarded2 } = functionsFrom(source("git-guard"), { exec: execMismatch }, ["guard", "probe", "guarded"]);
  const { perform: perform2 } = functionsFrom(source("ops"), { exec: execMismatch, READ, parseStatus, guard: guard2, probe: probe2, guarded: guarded2, buildOperations }, ["perform"]);
  const mismatch = await perform2({
    op: "tag",
    root: "/remote/repo",
    on: "ssh://remote-a",
    name: "v1",
    at: "deadbeef",
    expect: { branch: "main", refs: [["HEAD", "deadbeef"]], identity: { ...identity, on: "ssh://remote-b" } },
  });
  assert.match(mismatch.error ?? "", /no longer the same Git checkout/);
  assert.equal(mismatchCalls.some((c) => c.command === "git" && c.args.includes("tag")), false, "mutation must not run on mismatched target");
  assert.equal(mismatchCalls.some((c) => c.command === "sh" && c.args.some((a) => String(a).includes('exec "$@"'))), false, "guarded mutation must not run on mismatched target");
});


test("ref race: tag moved after UX pre-check but before guarded() mutation is refused (production perform path)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  const tagName = "race-tag";
  git("tag", tagName, head);
  assert.equal(git("rev-parse", `refs/tags/${tagName}`), head);

  // Move tag to a new commit (new SHA) on disk; we will let the UX pre-check see the OLD SHA,
  // then guarded() (authoritative, same-exec boundary) must see the NEW SHA on disk and refuse.
  const moved = (() => {
    // create a new commit on a side branch then point tag there
    git("checkout", "-b", "tmp-race");
    writeFileSync(join(root, "f.txt"), "two\n");
    git("add", "-A");
    git("commit", "-m", "Second");
    const sha = git("rev-parse", "HEAD");
    git("checkout", "main");
    git("branch", "-D", "tmp-race");
    // Move tag to the new commit.
    git("tag", "-f", tagName, sha);
    return sha;
  })();
  assert.equal(git("rev-parse", `refs/tags/${tagName}`), moved);
  assert.notEqual(moved, head);

  let guardRefReads = 0;
  let guardedCalls = 0;
  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    // guard() pre-check reads refs via git [...READ, "rev-parse","-q","--verify", name]
    const isRefRead = command === "git" && Array.isArray(args) && args.includes("rev-parse") && args.includes("--verify") && args.includes(`refs/tags/${tagName}`);
    if (isRefRead && guardedCalls === 0) {
      guardRefReads += 1;
      // Make the UX pre-check see the stale/original SHA so guard() passes.
      return { code: 0, stdout: head + "\n", stderr: "" };
    }
    if (isGuarded) {
      guardedCalls += 1;
      // Real guarded() runs against disk: it must detect the moved tag and refuse.
      return await exec(command, args, opts);
    }
    return await exec(command, args, opts);
  };

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec: wrappedExec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec: wrappedExec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({
    op: "tag-delete",
    root,
    on: null,
    name: tagName,
    expect: { branch: "main", refs: [[`refs/tags/${tagName}`, head], ["HEAD", head]], identity },
  });

  assert.ok(guardRefReads >= 1, "UX pre-check must have read the tag ref");
  assert.equal(guardedCalls, 1, "guarded() must be the authoritative boundary");
  assert.match(result.error ?? "", /not what it was a moment ago|no longer the same Git checkout/);
  // Tag must still point to the moved (new) SHA — mutation must not have run.
  assert.equal(gitRun(root, env, ["rev-parse", `refs/tags/${tagName}`]), moved);
});

test("branch race: branch switched after UX pre-check but before guarded() mutation is refused (production perform path)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  // Create another branch at the same HEAD with same file content.
  git("branch", "other", head);

  let guardBranchRead = 0;
  let guardedCalls = 0;
  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    // guard() pre-check reads branch via git [...READ, "symbolic-ref","-q","HEAD"]
    const isSymbolicRef = command === "git" && Array.isArray(args) && args.includes("symbolic-ref") && args.includes("HEAD");
    if (isSymbolicRef && guardedCalls === 0) {
      guardBranchRead += 1;
      // UX pre-check sees original branch.
      return { code: 0, stdout: "refs/heads/main\n", stderr: "" };
    }
    if (isGuarded) {
      guardedCalls += 1;
      return await exec(command, args, opts);
    }
    return await exec(command, args, opts);
  };

  // Switch actual on-disk branch after the pre-check would have passed (pre-check is faked above).
  // We switch before perform() so the real guarded() sees the new branch on disk.
  git("switch", "other");
  assert.equal(git("symbolic-ref", "--short", "HEAD"), "other");
  assert.equal(git("rev-parse", "HEAD"), head);

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec: wrappedExec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec: wrappedExec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({
    op: "tag",
    root,
    on: null,
    name: "should-not-exist",
    at: head,
    expect: { branch: "main", refs: [["HEAD", head]], identity },
  });

  assert.ok(guardBranchRead >= 1, "UX pre-check must have read the branch");
  assert.equal(guardedCalls, 1, "guarded() must be the authoritative boundary");
  assert.match(result.error ?? "", /branch changed|no longer the same Git checkout/);
  // Branch switch must remain; tag must not have been created.
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "other");
  assert.equal(gitRun(root, env, ["tag", "-l", "should-not-exist"]), "");
});

test("remote identity mismatch is rejected and no mutation runs on the wrong target", async () => {
  const on = "ssh://remote-host";
  const calls = [];
  const exec = async (command, args, opts = {}) => {
    calls.push({ command, args: [...args], on: opts.on ?? null, cwd: opts.cwd ?? null });
    // Probe returns a DIFFERENT checkout identity on the remote target.
    if (command === "sh" && Array.isArray(args) && String(args[1]).includes("rev-parse --show-toplevel")) {
      return { code: 0, stdout: ["/remote/repo", "/remote/repo/.git", "/remote/repo/.git", "99:99", "99:88", ""].join("\n"), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const identity = { root: "/remote/repo", dir: "/remote/repo/.git", common: "/remote/repo/.git", dirId: "10:20", commonId: "10:30", on };
  const result = await perform({
    op: "tag",
    root: "/remote/repo",
    on,
    name: "v1",
    at: "deadbeef",
    expect: { branch: "main", refs: [["HEAD", "deadbeef"]], identity },
  });

  assert.match(result.error ?? "", /no longer the same Git checkout/);
  assert.equal(calls.some((c) => c.command === "git" && c.args.includes("tag")), false);
  for (const c of calls) assert.equal(c.on, on);
});


test("stash race: stash ref moved after UX pre-check but before guarded() mutation is refused (production perform path)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  // Create two stashes so stash@{0} changes identity when one is dropped/pushed.
  writeFileSync(join(root, "f.txt"), "stash-one\n");
  git("stash", "push", "-m", "one");
  writeFileSync(join(root, "f.txt"), "stash-two\n");
  git("stash", "push", "-m", "two");
  const stashList = gitRun(root, env, ["stash", "list", "--format=%gd %H %s"]);
  const lines = stashList.split("\n").filter(Boolean);
  assert.ok(lines.length >= 2, "need two stashes");
  // stash@{0} is "two" (latest). Record its SHA.
  const stash0Sha = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]);
  const stash1Sha = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{1}"]);
  assert.notEqual(stash0Sha, stash1Sha);

  let guardRefReads = 0;
  let guardedCalls = 0;
  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    const isRefRead = command === "git" && Array.isArray(args) && args.includes("rev-parse") && args.includes("--verify") && args.includes("stash@{0}");
    if (isRefRead && guardedCalls === 0) {
      guardRefReads += 1;
      // UX pre-check sees the original stash@{0} SHA.
      return { code: 0, stdout: stash0Sha + "\n", stderr: "" };
    }
    if (isGuarded) {
      guardedCalls += 1;
      return await exec(command, args, opts);
    }
    return await exec(command, args, opts);
  };

  // Before perform(), mutate real stash stack so stash@{0} now points to former stash@{1}.
  // (Pre-check ref read is faked above; guarded() will see the real on-disk ref.)
  git("stash", "drop", "stash@{0}");
  const newStash0 = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]);
  assert.equal(newStash0, stash1Sha, "stash@{0} should now be the former stash@{1}");

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec: wrappedExec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec: wrappedExec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({
    op: "stash-drop",
    root,
    on: null,
    ref: "stash@{0}",
    expect: { branch: "main", refs: [["stash@{0}", stash0Sha], ["HEAD", head]], identity },
  });

  assert.ok(guardRefReads >= 1, "UX pre-check must have read stash ref");
  assert.equal(guardedCalls, 1, "guarded() must be the authoritative boundary");
  assert.match(result.error ?? "", /not what it was a moment ago|no longer the same Git checkout/);
  // The remaining stash (former stash@{1}, now stash@{0}) must still exist — drop must not have run.
  assert.equal(gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]), stash1Sha);
  assert.equal(gitRun(root, env, ["stash", "list"]).split("\n").filter(Boolean).length, 1);
});

test("guarded() allows mutation when branch/refs/identity are unchanged (production perform path)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({
    op: "tag",
    root,
    on: null,
    name: "ok-tag",
    at: head,
    expect: { branch: "main", refs: [["HEAD", head]], identity },
  });

  assert.equal(result.error, undefined);
  assert.equal(gitRun(root, env, ["rev-parse", "refs/tags/ok-tag^{commit}"]), head);
});

test("guarded() accepts detached HEAD when expect.branch is null and refuses when branch appears (detached->attached race)", async (t) => {
  const { root, env, exec, git, head } = await fixture(t);
  git("checkout", "--detach");
  // symbolic-ref exits non-zero on detached HEAD; confirm detached via rev-parse.
  const sym = await exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root });
  assert.notEqual(sym.code, 0, "HEAD must be detached");
  const { probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["probe", "guarded"]);
  const at = await probe(root, null);
  const identity = { root: at.root, dir: at.dir, common: at.common, dirId: at.dirId, commonId: at.commonId, on: null };

  // Positive: detached HEAD mutation allowed when expect.branch is null.
  const ok = await guarded(root, null, { branch: null, refs: [["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "detached-ok", head]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(gitRun(root, env, ["rev-parse", "refs/tags/detached-ok^{commit}"]), head);

  // Negative: pre-check/expect says detached, but checkout is now on a branch.
  git("switch", "-c", "rebound");
  assert.equal(git("symbolic-ref", "--short", "HEAD"), "rebound");
  const refused = await guarded(root, null, { branch: null, refs: [["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "should-not-exist-detached", head]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr || "", /branch changed/i);
  assert.equal(gitRun(root, env, ["tag", "-l", "should-not-exist-detached"]), "");
});

test("guarded() distinguishes missing ref from existing ref (missing expected stays missing)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  const { guard, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "guarded"]);
  const name = "refs/heads/absent-branch";
  // Positive: ref is missing and expected missing => mutation allowed.
  const ok = await guarded(root, null, { branch: "main", refs: [[name, ""], ["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "missing-ok", head]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(gitRun(root, env, ["rev-parse", "refs/tags/missing-ok^{commit}"]), head);

  // Negative: ref exists but was expected missing.
  git("branch", "absent-branch", head);
  const refused = await guarded(root, null, { branch: "main", refs: [[name, ""], ["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "missing-ref-nope", head]);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr || "", /not what it was a moment ago/);
  assert.equal(gitRun(root, env, ["tag", "-l", "missing-ref-nope"]), "");
});


test("stash race: stash ref moved after UX pre-check but before guarded() stash-pop is refused (production perform path)", async (t) => {
  const { root, env, exec, git, head, identity } = await fixture(t);
  writeFileSync(join(root, "f.txt"), "stash-one\n");
  git("stash", "push", "-m", "one");
  writeFileSync(join(root, "f.txt"), "stash-two\n");
  git("stash", "push", "-m", "two");
  const stash0Sha = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]);
  const stash1Sha = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{1}"]);
  assert.notEqual(stash0Sha, stash1Sha);

  let guardRefReads = 0;
  let guardedCalls = 0;
  const wrappedExec = async (command, args, opts = {}) => {
    const script = command === "sh" && Array.isArray(args) ? String(args[1] ?? "") : "";
    const isGuarded = script.includes("expect_root=$1") && script.includes('exec "$@"');
    const isRefRead = command === "git" && Array.isArray(args) && args.includes("rev-parse") && args.includes("--verify") && args.includes("stash@{0}");
    if (isRefRead && guardedCalls === 0) {
      guardRefReads += 1;
      return { code: 0, stdout: stash0Sha + "\n", stderr: "" };
    }
    if (isGuarded) { guardedCalls += 1; return await exec(command, args, opts); }
    return await exec(command, args, opts);
  };

  // Mutate real stash stack before perform(): stash@{0} now points to former stash@{1}.
  git("stash", "drop", "stash@{0}");
  const newStash0 = gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]);
  assert.equal(newStash0, stash1Sha);

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec: wrappedExec }, ["guard", "probe", "guarded"]);
  const { perform } = functionsFrom(source("ops"), { exec: wrappedExec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);

  const result = await perform({
    op: "stash-pop",
    root,
    on: null,
    ref: "stash@{0}",
    expect: { branch: "main", refs: [["stash@{0}", stash0Sha], ["HEAD", head]], identity },
  });

  assert.ok(guardRefReads >= 1, "UX pre-check must have read stash ref");
  assert.equal(guardedCalls, 1, "guarded() must be the authoritative boundary");
  assert.match(result.error ?? "", /not what it was a moment ago|no longer the same Git checkout/);
  // stash@{0} must still be the former stash@{1} — pop must not have applied/dropped.
  assert.equal(gitRun(root, env, ["rev-parse", "-q", "--verify", "stash@{0}"]), stash1Sha);
  assert.equal(gitRun(root, env, ["stash", "list"]).split("\n").filter(Boolean).length, 1);
});


test("a branch literally named __DETACHED__ is not confused with detached HEAD (sentinel collision regression)", async (t) => {
  const { root, env, exec, git, head } = await fixture(t);
  // Create and check out a branch whose name is the old detached sentinel.
  git("branch", "__DETACHED__", head);
  git("switch", "__DETACHED__");
  assert.equal(git("symbolic-ref", "--short", "HEAD"), "__DETACHED__");

  const { READ, parseStatus, buildOperations } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe, guarded } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe", "guarded"]);
  const at = await probe(root, null);
  const identity = { root: at.root, dir: at.dir, common: at.common, dirId: at.dirId, commonId: at.commonId, on: null };

  // guarded() must allow a mutation when the real branch is literally named "__DETACHED__".
  const result = await performLike();
  async function performLike() {
    const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe, guarded, buildOperations }, ["perform"]);
    return await perform({
      op: "tag",
      root,
      on: null,
      name: "detached-name-ok",
      at: head,
      expect: { branch: "__DETACHED__", refs: [["HEAD", head]], identity },
    });
  }

  assert.equal(result.error, undefined);
  assert.equal(gitRun(root, env, ["rev-parse", "refs/tags/detached-name-ok^{commit}"]), head);
  assert.equal(gitRun(root, env, ["symbolic-ref", "--short", "HEAD"]), "__DETACHED__");
});


test("symbolic-ref error (exit 128) is fail-closed for detached/attached expectations (no fail-open)", async (t) => {
  const { root, env, exec, head, identity } = await fixture(t);

  // guard() pre-check: intercept JS-level git call. Exit 128 must NOT be treated as detached.
  const badExec = async (command, args, opts = {}) => {
    const isSymbolicRef = command === "git" && Array.isArray(args) && args.includes("symbolic-ref") && args.includes("HEAD");
    if (isSymbolicRef) return { code: 128, stdout: "", stderr: "fatal: bad object HEAD" };
    return await exec(command, args, opts);
  };
  const { guard } = functionsFrom(source("git-guard"), { exec: badExec }, ["guard"]);
  const gDetached = await guard(root, null, (args) => badExec("git", args, { cwd: root }), { branch: null, refs: [["HEAD", head]], identity }, false);
  assert.match(gDetached ?? "", /no longer the same Git checkout/);
  const gAttached = await guard(root, null, (args) => badExec("git", args, { cwd: root }), { branch: "main", refs: [["HEAD", head]], identity }, false);
  assert.match(gAttached ?? "", /no longer the same Git checkout/);

  // guarded() boundary: shell runs real git, so make symbolic-ref fail with 128 by corrupting HEAD
  // while keeping repo identity resolvable (rev-parse --show-toplevel / --absolute-git-dir still work).
  const headFile = join(root, ".git", "HEAD");
  const headOrig = readFileSync(headFile, "utf8");
  writeFileSync(headFile, "ref: refs/heads/ broken\n");
  t.after(() => { try { writeFileSync(headFile, headOrig); } catch {} });
  const sym = spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root, env, encoding: "utf8" });
  assert.equal(sym.status, 128, "test setup must make symbolic-ref fail with 128");

  const { guarded } = functionsFrom(source("git-guard"), { exec }, ["guarded"]);
  const detached = await guarded(root, null, { branch: null, refs: [["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "must-not-run-detached", head]);
  assert.notEqual(detached.code, 0);
  assert.match(detached.stderr || "", /no longer the same Git checkout/);
  writeFileSync(headFile, headOrig); // restore so tag -l check runs in valid repo
  assert.equal(gitRun(root, env, ["tag", "-l", "must-not-run-detached"]), "");

  // Attached expected, same broken-HEAD condition.
  writeFileSync(headFile, "ref: refs/heads/ broken\n");
  const attached = await guarded(root, null, { branch: "main", refs: [["HEAD", head]], identity }, false, "git", ["--literal-pathspecs", "tag", "--", "must-not-run-attached", head]);
  assert.notEqual(attached.code, 0);
  assert.match(attached.stderr || "", /no longer the same Git checkout/);
  writeFileSync(headFile, headOrig);
  assert.equal(gitRun(root, env, ["tag", "-l", "must-not-run-attached"]), "");
});
