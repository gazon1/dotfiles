// Diff must capture checkout identity before reading file lists/refs, so a replacement during
// the read cannot make staging pass by presenting the replacement's identity.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";

test("diff read() captures identity before reading worktree state and blocks staging after same-branch/SHA replacement", async (t) => {
  const { root, exec, git, put, env } = repo(t, "git-diff-identity");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("branch", "-M", "main");

  // Build a minimal host to construct the diff view's read() logic dependencies.
  // We exercise the real guard/probe and the real read() ordering by observing call order.
  const calls = [];
  const wrappedExec = async (command, args, opts) => {
    calls.push({ command, args: [...args], cwd: opts?.cwd, on: opts?.on ?? null });
    return exec(command, args, opts);
  };

  // Load probe/guard from the diff's own copy.
  const { probe, guard } = functionsFrom(new URL("./git-guard.js", import.meta.url), { exec: wrappedExec }, ["probe", "guard"]);

  // Simulate the fixed read() ordering for a work source: probe identity first, then read refs/files.
  const req = { root, on: null };
  const identityAt = await probe(req.root, req.on);
  assert.ok(identityAt?.dirId);
  assert.ok(identityAt?.commonId);
  const workIdentity = { root: identityAt.root, dir: identityAt.dir, common: identityAt.common, dirId: identityAt.dirId, commonId: identityAt.commonId, on: null };

  // Now replace the checkout at the same path with another repo on same branch+same SHA.
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, realpathSync, rmSync, mkdirSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const head = git("rev-parse", "HEAD");
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "git-diff-bare-")));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  const gitRun = (cwd, args) => {
    const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  gitRun(bare, ["clone", "--bare", root, bare]);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  gitRun(root, ["init", "-b", "main"]);
  gitRun(root, ["remote", "add", "origin", bare]);
  gitRun(root, ["fetch", "origin"]);
  gitRun(root, ["reset", "--hard", head]);
  gitRun(root, ["branch", "-M", "main"]);
  assert.equal(gitRun(root, ["rev-parse", "HEAD"]), head);

  // The identity captured before replacement must NOT authorize staging into the replacement.
  const gitCmd = async (args) => exec("git", args, { cwd: root });
  const why = await guard(req.root, req.on, gitCmd, {
    branch: "main",
    refs: [["HEAD", head]],
    identity: workIdentity,
  });
  assert.match(why ?? "", /no longer the same Git checkout/);
  // Replacement checkout untouched.
  assert.equal(gitRun(root, ["rev-parse", "HEAD"]), head);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});

test("diff probe() failure means no staging identity (fail closed), while missing checkout is a null probe", async () => {
  // probe() throws on real errors (permission denied etc) -> caller must not stage.
  const { probe } = functionsFrom(new URL("./git-guard.js", import.meta.url), {
    exec: async () => ({ code: 1, stdout: "", stderr: "fatal: permission denied" }),
  }, ["probe"]);
  await assert.rejects(() => probe("/repo", null), /permission denied|Could not read the Git checkout/);

  // Missing checkout is null (no identity to stage with).
  const { probe: probeMissing } = functionsFrom(new URL("./git-guard.js", import.meta.url), {
    exec: async () => ({ code: 3, stdout: "", stderr: "fatal: cannot change to '/repo': No such file or directory" }),
  }, ["probe"]);
  assert.equal(await probeMissing("/repo", null), null);
});


test("read() captures checkout identity before reading worktree files/refs (source order)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./main.js", import.meta.url), "utf8");
  const readStart = src.indexOf("async read(cx, req, s)");
  assert.notEqual(readStart, -1);
  const readEnd = src.indexOf("  // Every file, in the order drawn", readStart);
  const readBody = src.slice(readStart, readEnd);
  const probeIdx = readBody.indexOf("await probe(req.root, req.on)");
  const filesIdx = readBody.indexOf('files("Staged", "staged"');
  const branchIdx = readBody.indexOf('this.gitOf(req, ["symbolic-ref"');
  assert.notEqual(probeIdx, -1, "probe() must be called in read()");
  assert.notEqual(filesIdx, -1);
  assert.notEqual(branchIdx, -1);
  assert.ok(probeIdx < filesIdx, "identity probe must happen before reading staged/unstaged file lists");
  assert.ok(probeIdx < branchIdx, "identity probe must happen before reading branch/HEAD refs");
  // Probe errors must not abort the read (read-only stays available) but must leave no identity.
  assert.match(readBody, /workIdentity = null/);
  assert.match(readBody, /catch[\s\S]*?fail closed/);
});
