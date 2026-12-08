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

  const { READ, parseStatus } = await import(new URL("./git.js", import.meta.url));
  const { guard, probe } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe }, ["perform"]);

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
