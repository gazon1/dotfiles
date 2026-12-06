// The batch flow against a real git: a checkout is made from the commit that was
// checked, keeps the base it was made from, and is refused when the base changed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "launchAgent", "LAUNCH"]);
const gitApi = functionsFrom(source("git-worktree.js"), {}, ["createGit"]);

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };

function fixture(t) {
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
  git("init", "-qb", "main");
  git("commit", "-qm", "Initial", "--allow-empty");
  const plan = {
    repoTop: root, commonDir: join(root, ".git"), branch: "batch-2-5",
    path: join(base, "worktrees", "repo", "batch-2-5"), base: "main", machine: "",
    tab: "#2 #5", argv: ["claude"], task: "task", timeout: 60_000, id: "abc123456789",
  };
  return { base, root, git, exec, plan, api: gitApi.createGit(exec, "") };
}

test("the checkout is made from the commit that was checked, and remembers it", async t => {
  const fx = fixture(t);
  const sha = fx.git("rev-parse", "main");
  const made = await flow.resolveWorktree(fx.api, fx.plan);
  assert.equal(made.status, "ok", made.error);
  assert.equal(fx.git("-C", fx.plan.path, "rev-parse", "HEAD"), sha, "the checkout is at the checked commit");
  assert.equal(fx.git("config", "--get", "batch." + fx.plan.id + ".base"), "main");
  assert.equal(fx.git("config", "--get", "batch." + fx.plan.id + ".base-sha"), sha);
});

test("a branch of another base is refused: nothing says where it came from", async t => {
  const fx = fixture(t);
  fx.git("branch", "batch-2-5", "main");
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
  assert.equal(fx.git("-C", fx.plan.path, "branch", "--show-current"), "batch-2-5");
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
  fx.git("branch", "other", "main");
  fx.git("worktree", "remove", fx.plan.path);
  const again = await flow.resolveWorktree(fx.api, { ...fx.plan, base: "other" });
  assert.equal(again.status, "conflict");
  assert.match(again.error, /was made from main, not from other/);
});

test("two dialogs of the same batch ask Herdr once, even before it shows the space", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  const runs = [];
  // Herdr registers nothing right away: the space shows up only later.
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => runs.push({ name, args }) };
  const first = await flow.launchAgent(herdr, fx.plan, fx.exec);
  const second = await flow.launchAgent(herdr, fx.plan, fx.exec);
  assert.equal(first.state, flow.LAUNCH.REQUESTED);
  assert.equal(second.state, flow.LAUNCH.UNKNOWN);
  assert.equal(runs.length, 1, "one launch for one batch");
});

test("a launch that Herdr refused is asked for again", async t => {
  const fx = fixture(t);
  assert.equal((await flow.resolveWorktree(fx.api, fx.plan)).status, "ok");
  const runs = [];
  const broken = { spaces: () => [], agents: () => [], run: () => { throw new Error("no such machine"); } };
  const first = await flow.launchAgent(broken, fx.plan, fx.exec);
  assert.equal(first.state, flow.LAUNCH.FAILED);
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => runs.push({ name, args }) };
  const second = await flow.launchAgent(herdr, fx.plan, fx.exec);
  assert.equal(second.state, flow.LAUNCH.REQUESTED);
  assert.equal(runs.length, 1);
});
