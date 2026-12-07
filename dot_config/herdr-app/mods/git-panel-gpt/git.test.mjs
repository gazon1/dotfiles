// What the parsers make of what a real git prints.
//
// The output is not written out here as a string: a temporary repository makes it, and the
// parsers read it. A name with a space, a tab or a newline in it is a name git really has.
import test from "node:test";
import assert from "node:assert/strict";
import { repo } from "../../../../docs/tests/git-repo.mjs";
import { logArgs, parseLog, parseNameStatus, parseNumstat, parseRefs, parseStashes, parseStatus, refArgs, stashArgs, statusArgs } from "./git.js";

test("parseStatus reads the files git says, with their marks", (t) => {
  const { root, git, put } = repo(t);
  put("kept.txt", "one\n");
  put("staged.txt", "one\n");
  put("a file.txt", "one\n");
  put("-dash.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  put("staged.txt", "two\n");
  git("add", "staged.txt");
  put("kept.txt", "two\n");
  put("-dash.txt", "two\n");
  put("new file.txt", "new\n");
  put("tab\there.txt", "new\n");
  put("nl\nhere.txt", "new\n");

  const status = parseStatus(git(...statusArgs));
  assert.equal(status.branch, "main");
  assert.equal(status.oid, git("rev-parse", "HEAD"));
  assert.deepEqual(status.staged, [{ path: "staged.txt", mark: "M" }]);
  assert.deepEqual(status.unstaged, [
    { path: "-dash.txt", mark: "M" },
    { path: "kept.txt", mark: "M" },
    { path: "new file.txt", mark: "U" },
    { path: "nl\nhere.txt", mark: "U" },
    { path: "tab\there.txt", mark: "U" },
  ]);
  assert.equal(root.length > 0, true);
});

test("parseStatus knows a detached HEAD and a repository without a commit", (t) => {
  const { git } = repo(t);
  const empty = parseStatus(git(...statusArgs));
  assert.equal(empty.branch, "main");
  assert.equal(empty.oid, null);

  git("commit", "--allow-empty", "-m", "First");
  git("checkout", "--detach");
  const detached = parseStatus(git(...statusArgs));
  assert.equal(detached.branch, null);
  assert.equal(detached.oid, git("rev-parse", "HEAD"));
});

test("parseStatus marks a conflict as not resolved", (t) => {
  const { exec, git, put } = repo(t);
  put("f.txt", "base\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("checkout", "-b", "other");
  put("f.txt", "other\n");
  git("commit", "-am", "Other");
  git("checkout", "main");
  put("f.txt", "main\n");
  git("commit", "-am", "Main");
  exec("git", ["merge", "other"]); // the merge fails: that is the conflict

  const status = parseStatus(git(...statusArgs));
  assert.deepEqual(status.unstaged, [{ path: "f.txt", mark: "!" }]);
  assert.deepEqual(status.staged, []);
});

test("parseRefs tells the branches, the remote branches and the tags apart", (t) => {
  const { git, put } = repo(t);
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  const first = git("rev-parse", "HEAD");
  git("branch", "feature/x");
  git("tag", "light");
  git("tag", "-a", "annotated", "-m", "An annotated tag");
  // A remote whose own name has a slash in it: where its name ends is not told by the slash.
  git("remote", "add", "team/one", "https://example.invalid/one");
  git("update-ref", "refs/remotes/team/one/main", first);
  git("remote", "add", "origin", "https://example.invalid/origin");
  git("update-ref", "refs/remotes/origin/main", first);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("config", "branch.main.remote", "origin");
  git("config", "branch.main.merge", "refs/heads/main");
  put("f.txt", "two\n");
  git("commit", "-am", "Second");

  const refs = parseRefs(git(...refArgs), ["team/one", "origin"]);
  const main = refs.heads.find((h) => h.name === "main");
  assert.equal(main.sha, git("rev-parse", "HEAD"));
  assert.equal(main.upstream, "origin/main");
  assert.equal(main.ahead, 1);
  assert.equal(main.behind, 0);
  assert.equal(main.gone, false);
  assert.equal(main.checkedOut, true);
  assert.equal(main.subject, "Second");
  assert.ok(refs.heads.some((h) => h.name === "feature/x"));

  const remote = refs.remotes.find((r) => r.name === "team/one/main");
  assert.equal(remote.remote, "team/one");
  assert.equal(remote.branch, "main");
  assert.equal(remote.sha, first);
  assert.ok(!refs.remotes.some((r) => r.name === "origin/HEAD"));

  const annotated = refs.tags.find((tag) => tag.name === "annotated");
  assert.equal(annotated.sha, first);
  assert.equal(refs.tags.find((tag) => tag.name === "light").sha, first);
});

test("parseLog reads the commits, with their parents", (t) => {
  const { git, put } = repo(t);
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  git("checkout", "-b", "other");
  put("g.txt", "two\n");
  git("add", "g.txt");
  git("commit", "-am", "Second");
  git("checkout", "main");
  put("h.txt", "three\n");
  git("add", "h.txt");
  git("commit", "-am", "Third");
  git("merge", "--no-ff", "-m", "Merged", "other");

  const log = parseLog(git(...logArgs(10)));
  const merged = log.find((c) => c.subject === "Merged");
  assert.equal(merged.parents.length, 2);
  assert.equal(merged.author, "Fixture");
  assert.ok(merged.time > 0);
  assert.deepEqual(log.map((c) => c.subject).slice(0, 2), ["Merged", "Third"]);
});

test("parseStashes reads the stashes, newest first", (t) => {
  const { git, put } = repo(t);
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  put("f.txt", "two\n");
  git("stash", "push", "-m", "Kept for later");
  put("f.txt", "three\n");
  git("stash", "push", "-m", "Also kept");

  const stashes = parseStashes(git(...stashArgs));
  assert.equal(stashes.length, 2);
  assert.equal(stashes[0].ref, "stash@{0}");
  assert.equal(stashes[0].index, 0);
  assert.match(stashes[0].subject, /Also kept/);
  assert.equal(stashes[1].ref, "stash@{1}");
  assert.equal(stashes[1].index, 1);
  assert.ok(stashes[0].sha !== stashes[1].sha);
});

test("parseNumstat and parseNameStatus read the paths as they are", (t) => {
  const { git, put } = repo(t);
  put("tab\there.txt", "one\n");
  put("nl\nhere.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  put("tab\there.txt", "one\nextra\n");
  put("nl\nhere.txt", "one\nextra\n");

  const numstat = parseNumstat(git("diff", "--numstat", "-z"));
  assert.deepEqual(numstat["tab\there.txt"], { add: 1, del: 0, binary: false });
  assert.deepEqual(numstat["nl\nhere.txt"], { add: 1, del: 0, binary: false });
  const names = parseNameStatus(git("diff", "--name-status", "-z"));
  assert.deepEqual(names.map((n) => n.path).sort(), ["nl\nhere.txt", "tab\there.txt"]);
  assert.deepEqual(names.map((n) => n.mark), ["M", "M"]);
});
