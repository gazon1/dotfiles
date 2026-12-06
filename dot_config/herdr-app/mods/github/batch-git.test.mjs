// The batch flow against a real git: the checkout is made from the commit that
// was checked, the base is written down before the branch is made, and the
// claim on the launch is made once. The repositories here are temporary ones,
// with both hash formats git knows.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "launchAgent", "LAUNCH", "batchRef", "launchRef"]);
const gitApi = functionsFrom(source("git-worktree.js"), {}, ["createGit", "hashText"]);

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };

function fixture(t, o = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "github-batch-git-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  mkdirSync(root);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: root, env: ENV, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return (r.stdout || "").trim();
  };
  const exec = (command, args, opts = {}) => {
    const r = spawnSync(command, args, { cwd: opts.cwd, env: ENV, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
  };
  if (o.sha256) git("init", "-q", "--object-format=sha256", "-b", "main", ".");
  else git("init", "-qb", "main");
  git("commit", "-qm", "Initial", "--allow-empty");
  const plan = {
    repoTop: root, commonDir: join(root, ".git"), branch: "batch-2-5-" + "a".repeat(32),
    path: join(base, "worktrees", "repo", "batch-2-5"), base: "main", machine: "",
    tab: "#2 #5", argv: ["claude"], task: "task", timeout: 60_000, id: "a".repeat(32),
  };
  return { base, root, git, exec, plan, api: gitApi.createGit(exec, "") };
}

test("the checkout is made from the commit that was checked, and the base is written down", async t => {
  const fx = fixture(t);
  const sha = fx.git("rev-parse", "main");
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "ok", made.error);
  assert.equal(fx.git("-C", fx.plan.path, "rev-parse", "HEAD"), sha, "the checkout is at the checked commit");
  assert.equal(fx.git("rev-parse", flow.batchRef(fx.plan.id, fx.plan.base)), sha, "the base of the batch is in the repository");
});

test("a run that was interrupted after the base was written down is continued", async t => {
  const fx = fixture(t);
  const sha = fx.git("rev-parse", "main");
  // The base is written down, and then the process is gone.
  fx.git("update-ref", flow.batchRef(fx.plan.id, fx.plan.base), sha, "");
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "ok", made.error);
  assert.equal(fx.git("-C", fx.plan.path, "branch", "--show-current"), fx.plan.branch);
  assert.equal(fx.git("-C", fx.plan.path, "rev-parse", "HEAD"), sha);
});

test("a run that was interrupted after the branch was made is continued", async t => {
  const fx = fixture(t);
  const sha = fx.git("rev-parse", "main");
  fx.git("update-ref", flow.batchRef(fx.plan.id, fx.plan.base), sha, "");
  fx.git("branch", fx.plan.branch, sha);
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "ok", made.error);
  assert.equal(fx.git("-C", fx.plan.path, "branch", "--show-current"), fx.plan.branch);
});

test("a branch of another base is refused: nothing says where it came from", async t => {
  const fx = fixture(t);
  fx.git("branch", fx.plan.branch, "main");
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /nothing says what it was made from/);
});

test("a batch continues after the base moved forward, and after its worktree was removed", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  // The base moved forward, and the checkout of the batch is gone.
  fx.git("commit", "-qm", "Second", "--allow-empty");
  fx.git("worktree", "remove", fx.plan.path);
  const again = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(again.status, "ok", again.error);
  assert.equal(fx.git("-C", fx.plan.path, "branch", "--show-current"), fx.plan.branch);
});

test("a base that was rewritten is refused", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  // The base was rewritten: the commit the branch was made from is not in it any more.
  fx.git("checkout", "-q", "--orphan", "rewritten");
  fx.git("commit", "-qm", "Other", "--allow-empty");
  fx.git("branch", "-f", "main", "rewritten");
  fx.git("checkout", "-q", "main");
  fx.git("worktree", "remove", fx.plan.path);
  const again = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(again.status, "conflict");
  assert.match(again.error, /rewritten/);
});

test("another base ref is refused: the base does not change silently", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  // Another base, with a history of its own: the batch cannot be made from it.
  fx.git("checkout", "-q", "--orphan", "other");
  fx.git("commit", "-qm", "Other", "--allow-empty");
  fx.git("checkout", "-q", "main");
  fx.git("worktree", "remove", fx.plan.path);
  const again = await flow.resolveWorktree(fx.api, { ...fx.plan, base: "other" });
  assert.equal(again.status, "conflict");
  assert.match(again.error, /made from main, not from other/);
});

test("a base that only moved forward continues the batch", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  // The base moved forward: the commit of the batch is still in it.
  fx.git("commit", "-qm", "Second", "--allow-empty");
  fx.git("worktree", "remove", fx.plan.path);
  const again = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(again.status, "ok", again.error);
});

test("the claim on the launch is made once, and two dialogs ask Herdr once", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  const runs = [];
  // Herdr registers nothing right away: the space shows up only later.
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => runs.push({ name, args }) };
  const first = await flow.launchAgent(herdr, fx.plan, fx.api);
  const second = await flow.launchAgent(herdr, fx.plan, fx.api);
  assert.equal(first.state, flow.LAUNCH.REQUESTED);
  assert.equal(second.state, flow.LAUNCH.UNKNOWN);
  assert.equal(runs.length, 1, "one launch for one batch");
  assert.ok(fx.git("rev-parse", flow.launchRef(fx.plan.id)), "the claim is in the repository");
});

test("a launch that Herdr refused is asked for again", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  const runs = [];
  const broken = { spaces: () => [], agents: () => [], run: () => { throw new Error("no such machine"); } };
  const first = await flow.launchAgent(broken, fx.plan, fx.api);
  assert.equal(first.state, flow.LAUNCH.FAILED);
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => runs.push({ name, args }) };
  const second = await flow.launchAgent(herdr, fx.plan, fx.api);
  assert.equal(second.state, flow.LAUNCH.REQUESTED);
  assert.equal(runs.length, 1);
});

test("a repository of SHA-256 holds the base and the claim as well", async t => {
  const fx = fixture(t, { sha256: true });
  const sha = fx.git("rev-parse", "main");
  assert.equal(sha.length, 64, "the commit is a SHA-256 one");
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "ok", made.error);
  assert.equal(fx.git("rev-parse", flow.batchRef(fx.plan.id, fx.plan.base)), sha);
  const runs = [];
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => runs.push({ name, args }) };
  const first = await flow.launchAgent(herdr, fx.plan, fx.api);
  const second = await flow.launchAgent(herdr, fx.plan, fx.api);
  assert.equal(first.state, flow.LAUNCH.REQUESTED);
  assert.equal(second.state, flow.LAUNCH.UNKNOWN);
  assert.equal(runs.length, 1, "one launch for one batch");
});

test("the identity of a batch is hashed by git, the same way every time", async t => {
  const fx = fixture(t);
  const one = await gitApi.hashText(fx.exec, fx.root, "", "github.com/gazon1/dotfiles#2,5");
  const two = await gitApi.hashText(fx.exec, fx.root, "", "github.com/gazon1/dotfiles#2,5");
  assert.equal(one.status, "ok");
  assert.equal(one.hash, two.hash);
  assert.match(one.hash, /^[0-9a-f]{40,64}$/);
});

// The steps of the flow, one by one, with a fault after each of them: the flow
// must end in a checkout that is right, or in a conflict a person can see.
// It may never remove a branch, a checkout or anything a person made.

// An exec that refuses the commands that are named.
const refusing = (exec, match) => (command, args, opts) => {
  if (match(args || [])) return { code: 1, stdout: "", stderr: "refused for the test" };
  return exec(command, args, opts);
};

test("the worktrees cannot be read: an error, not an empty list", async t => {
  const fx = fixture(t);
  const api = gitApi.createGit(refusing(fx.exec, (args) => args[0] === "worktree" && args[1] === "list"), "");
  const made = await flow.resolveWorktree(api, fx.plan);
  assert.equal(made.status, "error");
  assert.match(made.error, /worktree/i);
});

test("the base cannot be read: an error, not an absent base", async t => {
  const fx = fixture(t);
  const api = gitApi.createGit(refusing(fx.exec, (args) => args[0] === "for-each-ref"), "");
  const made = await flow.resolveWorktree(api, fx.plan);
  assert.equal(made.status, "error");
});

test("the checkout is made and the check after it fails: nothing is removed", async t => {
  const fx = fixture(t);
  let added = false;
  const exec = (command, args, opts) => {
    if (args[0] === "worktree" && args[1] === "add") {
      const r = fx.exec(command, args, opts);
      added = true;
      return r;
    }
    // The check of the checkout that was just made fails.
    if (added && args[0] === "-C") return { code: 1, stdout: "", stderr: "the check failed" };
    return fx.exec(command, args, opts);
  };
  const made = await flow.resolveWorktree(gitApi.createGit(exec, ""), fx.plan);
  assert.equal(made.status, "error");
  // The checkout is still there: a failed check removes nothing.
  assert.ok(fx.git("worktree", "list", "--porcelain").includes(fx.plan.path), "the checkout was left alone");
  assert.ok(fx.git("branch", "--list", fx.plan.branch).includes(fx.plan.branch), "the branch was left alone");
});

test("the checkout fails and the branch is there: the branch is kept, and no second checkout is made", async t => {
  const fx = fixture(t);
  const sha = fx.git("rev-parse", "main");
  // The base is written down and the branch is made, and then the checkout fails.
  fx.git("update-ref", flow.batchRef(fx.plan.id, fx.plan.base), sha, "");
  fx.git("branch", fx.plan.branch, sha);
  const api = gitApi.createGit(refusing(fx.exec, (args) => args[0] === "worktree" && args[1] === "add"), "");
  const made = await flow.resolveWorktree(api, fx.plan);
  assert.notEqual(made.status, "ok");
  assert.ok(fx.git("branch", "--list", fx.plan.branch).includes(fx.plan.branch), "the branch was not removed");
  assert.equal(fx.git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "no checkout was made");
});

test("two dialogs that make the same batch at the same time make one checkout", async t => {
  const fx = fixture(t);
  const [one, two] = await Promise.all([flow.resolveWorktree(fx.api, fx.plan), flow.resolveWorktree(fx.api, fx.plan)]);
  assert.equal(one.status, "ok", one.error);
  assert.equal(two.status, "ok", two.error);
  const checkouts = fx.git("worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));
  assert.equal(checkouts.length, 2, "the repository and one checkout of the batch");
  assert.equal(fx.git("-C", fx.plan.path, "branch", "--show-current"), fx.plan.branch);
});
