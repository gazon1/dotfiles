import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const git = functionsFrom(source("git-worktree.js"), {}, ["worktrees", "inspectCheckout", "branchExists", "resolveRef", "addWorktree", "readRef", "createRef", "deleteRef", "hashText", "isAncestor", "headSha"]);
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

test("a path that git cannot look at is an error, not an absent checkout", async () => {
  const exec = async () => ({ code: 128, stdout: "", stderr: "fatal: cannot change to '/nope': No such file or directory" });
  const check = await git.inspectCheckout(exec, "/nope", null);
  assert.equal(check.status, "error");
  assert.match(check.error, /No such file or directory/);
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

test("a ref of a batch is read, and one that is not there is absent, not broken", async () => {
  const seen = [];
  const exec = async (command, args) => {
    seen.push(args);
    if (args[0] === "rev-parse") return { code: 1, stdout: "", stderr: "" };
    return ok("");
  };
  assert.equal((await git.readRef(exec, "/repo", null, "refs/herdr/batches/v1/x")).status, "absent");
  assert.equal(seen[0].join(" "), "rev-parse --verify --quiet refs/herdr/batches/v1/x");
  const broken = async () => ({ code: 128, stdout: "", stderr: "fatal: unable to read refs" });
  assert.equal((await git.readRef(broken, "/repo", null, "refs/herdr/batches/v1/x")).status, "error");
});

test("a ref is made once: git compares and swaps, and says so when it is there", async () => {
  const seen = [];
  const exec = async (command, args) => {
    seen.push(args);
    return ok("");
  };
  const made = await git.createRef(exec, "/repo", null, "refs/herdr/batches/v1/x", "abc");
  assert.equal(made.status, "ok");
  assert.equal(seen[0].length, 4);
  assert.equal(seen[0][3], "", "the empty old value means: it must not exist");
  // The ref is there: somebody made it first, and that is not an error.
  const taken = async (command, args) => (args[0] === "update-ref"
    ? { code: 128, stdout: "", stderr: "fatal: cannot lock ref: reference already exists" }
    : ok("abc"));
  const again = await git.createRef(taken, "/repo", null, "refs/herdr/batches/v1/x", "abc");
  assert.equal(again.status, "taken");
  // Git could not do it, and the ref is not there either: that is an error.
  const broken = async (command, args) => (args[0] === "update-ref"
    ? { code: 128, stdout: "", stderr: "fatal: unable to lock ref" }
    : { code: 128, stdout: "", stderr: "fatal: bad object" });
  const failed = await git.createRef(broken, "/repo", null, "refs/herdr/batches/v1/x", "abc");
  assert.equal(failed.status, "error");
  assert.match(failed.error, /unable to lock/);
});

test("a ref is given back", async () => {
  const seen = [];
  const exec = async (command, args) => { seen.push(args); return ok(""); };
  assert.equal((await git.deleteRef(exec, "/repo", null, "refs/herdr/batch-launch/x")).status, "ok");
  assert.equal(seen[0].join(" "), "update-ref -d refs/herdr/batch-launch/x");
});

test("a ref is given back only when it still holds what we put there", async () => {
  const seen = [];
  const exec = async (command, args) => {
    seen.push(args);
    // git: the ref is at something else than what we expect.
    return { code: 1, stdout: "", stderr: "error: cannot lock ref 'refs/herdr/batch-launch/x': is at b but expected a" };
  };
  const given = await git.deleteRef(exec, "/repo", null, "refs/herdr/batch-launch/x", "a".repeat(40));
  assert.equal(given.status, "taken", "a ref that is not ours is not removed");
  assert.equal(seen[0].join(" "), "update-ref -d refs/herdr/batch-launch/x " + "a".repeat(40));
});

test("the hash of a text is made by git, and the text is an argument, not a command", async () => {
  const seen = [];
  const exec = async (command, args) => { seen.push({ command, args }); return ok("a".repeat(40)); };
  const hashed = await git.hashText(exec, "/repo", null, "github.com/gazon1/dotfiles#2,5");
  assert.equal(hashed.status, "ok");
  assert.equal(hashed.hash, "a".repeat(40));
  assert.equal(seen[0].command, "sh");
  assert.ok(seen[0].args[0] === "-c", "the text is given to the shell as an argument");
  assert.ok(seen[0].args.includes("github.com/gazon1/dotfiles#2,5"), "the text is not part of the command");
  assert.ok(!seen[0].args[1].includes("#2,5"), "the text is not part of the command");
  const broken = async () => ({ code: 1, stdout: "", stderr: "git: command not found" });
  assert.equal((await git.hashText(broken, "/repo", null, "x")).status, "error");
});

test("a commit that is in the history of another one is told apart from one that is not", async () => {
  const yes = async () => ({ code: 0, stdout: "", stderr: "" });
  const no = async () => ({ code: 1, stdout: "", stderr: "" });
  assert.equal((await git.isAncestor(yes, "/repo", null, "a", "b")).yes, true);
  assert.equal((await git.isAncestor(no, "/repo", null, "a", "b")).yes, false);
  const broken = async () => ({ code: 128, stdout: "", stderr: "fatal: bad revision" });
  assert.equal((await git.isAncestor(broken, "/repo", null, "a", "b")).status, "error");
});
