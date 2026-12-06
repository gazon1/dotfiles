import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const git = functionsFrom(source("git-worktree.js"), {}, ["worktrees", "inspectCheckout", "branchExists", "resolveRef", "addWorktree", "readConfig", "writeConfig", "isAncestor", "headSha"]);
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

test("the timeout belongs to the git call", async () => {
  const seen = [];
  const exec = async (command, args, options) => { seen.push({ command, args, options }); return ok(""); };
  const made = await git.addWorktree(exec, "/repo", null, { path: "/wt", branch: "b", base: "main", timeout: 600000 });
  assert.equal(made.status, "ok");
  assert.equal(seen[0].options.timeout, 600000, "exec got the timeout");
  assert.equal(seen[0].args.join(" "), "worktree add -b b /wt main");
});

test("a failed worktree list is an error, not an empty list", async () => {
  const exec = async () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
  const listed = await git.worktrees(exec, "/nope", null);
  assert.equal(listed.status, "error");
  assert.match(listed.error, /not a git repository/);
});

test("a path that is not there is absent, not broken", async () => {
  const exec = async () => ({ code: 128, stdout: "", stderr: "fatal: cannot change to '/nope': No such file or directory" });
  const check = await git.inspectCheckout(exec, "/nope", null);
  assert.equal(check.status, "ok");
  assert.equal(check.exists, false);
});

test("a path that cannot be looked at is an error, not an absent checkout", async () => {
  const denied = async () => ({ code: 128, stdout: "", stderr: "fatal: cannot change to '/wt': Permission denied" });
  const check = await git.inspectCheckout(denied, "/wt", null);
  assert.equal(check.status, "error");
  assert.match(check.error, /Permission denied/);
  const notDir = async () => ({ code: 128, stdout: "", stderr: "fatal: cannot change to '/wt': Not a directory" });
  assert.equal((await git.inspectCheckout(notDir, "/wt", null)).status, "error");
});

test("a git that could not look is an error, not an absent checkout", async () => {
  const exec = async () => ({ code: -1, stdout: "", stderr: "git: command not found" });
  const check = await git.inspectCheckout(exec, "/wt", null);
  assert.equal(check.status, "error");
  assert.match(check.error, /command not found/);
});

test("a branch that git could not read is an error, not a missing branch", async () => {
  const broken = async () => ({ code: 128, stdout: "", stderr: "fatal: unable to read refs" });
  assert.equal((await git.branchExists(broken, "/repo", null, "b")).status, "error");
  const missing = async () => ({ code: 1, stdout: "", stderr: "" });
  assert.equal((await git.branchExists(missing, "/repo", null, "b")).exists, false);
});

test("the worktrees of a repository are read with their branch", async () => {
  const exec = async () => ok("worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /wt\nHEAD def\nbranch refs/heads/batch-2-5\n");
  const listed = await git.worktrees(exec, "/repo", null);
  assert.equal(listed.status, "ok");
  assert.equal(listed.list.length, 2);
  assert.equal(listed.list[1].branch, "batch-2-5");
  assert.equal(listed.list[1].path, "/wt");
});

test("what a batch keeps in the repository's configuration is read and written", async () => {
  const seen = [];
  const exec = async (command, args) => {
    seen.push(args);
    if (args[1] === "--get") return { code: 1, stdout: "", stderr: "" };
    return ok("");
  };
  assert.equal((await git.readConfig(exec, "/repo", null, "batch.x.base")).status, "absent");
  assert.equal(seen[0].join(" "), "config --get batch.x.base");
  const wrote = await git.writeConfig(exec, "/repo", null, "batch.x.base", "main");
  assert.equal(wrote.status, "ok");
  assert.equal(seen[1].join(" "), "config batch.x.base main");
});

test("a commit that is in the history of another one is told apart from one that is not", async () => {
  const yes = async () => ({ code: 0, stdout: "", stderr: "" });
  const no = async () => ({ code: 1, stdout: "", stderr: "" });
  assert.equal((await git.isAncestor(yes, "/repo", null, "a", "b")).yes, true);
  assert.equal((await git.isAncestor(no, "/repo", null, "a", "b")).yes, false);
  const broken = async () => ({ code: 128, stdout: "", stderr: "fatal: bad revision" });
  assert.equal((await git.isAncestor(broken, "/repo", null, "a", "b")).status, "error");
});
