// What the panel does to a repository when the screen it was looked at is no longer true.
//
// Every request carries what must still be true when it runs: the branch, and the refs. A
// dialog that waited too long, a name that looks like an option, a path with a newline in it:
// none of them may change what the write does.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";
import { READ, parseStatus } from "./git.js";

const source = name => new URL(`./${name}.js`, import.meta.url);

function fixture(t) {
  const { root, exec, git, put } = repo(t, "git-panel-write");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  const { guard, probe } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe"]);
  const { perform } = functionsFrom(source("ops"), { exec, READ, parseStatus, guard, probe }, ["perform"]);
  // What the panel saw a moment ago: the branch, and the refs the action was based on.
  const fresh = () => ({ branch: "main", refs: [["HEAD", git("rev-parse", "HEAD")]] });
  return { root, exec, git, put, perform, fresh };
}

test("a dialog that waited too long refuses the write, and nothing changes", async (t) => {
  const { root, git, put, perform, fresh } = fixture(t);
  put("f.txt", "two\n");
  const expect = fresh();
  git("commit", "--allow-empty", "-m", "Second");
  const before = git("status", "--porcelain=v2", "-z");

  const result = await perform({ op: "stage", root, on: null, expect, paths: ["f.txt"] });
  assert.match(result.error, /HEAD is not what it was/);
  assert.equal(git("status", "--porcelain=v2", "-z"), before);
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

test("a branch that changed refuses the write", async (t) => {
  const { root, git, put, perform, fresh } = fixture(t);
  put("f.txt", "two\n");
  const expect = fresh();
  git("checkout", "-b", "other");

  const result = await perform({ op: "stage", root, on: null, expect, paths: ["f.txt"] });
  assert.match(result.error, /branch changed/);
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

const NAMES = ["a file.txt", "-dash.txt", "st*ar[1].txt", "co:lon.txt", "tab\there.txt", "nl\nbreak.txt"];

test("a path is that path and no other, whatever is in its name", async (t) => {
  const { root, git, put, perform, fresh } = fixture(t);
  for (const name of NAMES) put(name, "one\n");
  git("add", "-A");
  git("commit", "-m", "The files");
  for (const name of NAMES) put(name, "two\n");
  const expect = fresh();
  const cached = () => git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean).sort();

  const staged = [];
  for (const name of NAMES) {
    assert.equal((await perform({ op: "stage", root, on: null, expect, paths: [name] })).error, undefined);
    staged.push(name);
    assert.deepEqual(cached(), [...staged].sort());
  }
  for (const name of NAMES) {
    assert.equal((await perform({ op: "unstage", root, on: null, expect, paths: [name] })).error, undefined);
    staged.shift();
    assert.deepEqual(cached(), [...staged].sort());
    assert.equal(readFileSync(join(root, name), "utf8"), "two\n");
  }
  const discarded = [];
  for (const name of NAMES) {
    assert.equal((await perform({ op: "discard", root, on: null, expect, path: name })).note, "Kept as a stash");
    discarded.push(name);
    assert.equal(readFileSync(join(root, name), "utf8"), "one\n");
    for (const other of NAMES.filter((n) => !discarded.includes(n))) {
      assert.equal(readFileSync(join(root, other), "utf8"), "two\n");
    }
  }
  assert.equal(git("stash", "list").split("\n").length, NAMES.length);
});

test("a name that looks like an option is a name, not an option", async (t) => {
  const { root, git, perform, fresh } = fixture(t);
  git("remote", "add", "--", "--receive-pack=evil", "/nonexistent");
  const expect = fresh();

  const push = await perform({ op: "push", root, on: null, expect, branch: "main", remote: "--receive-pack=evil", track: false });
  assert.match(push.error, /does not appear to be a git repository/);
  const forward = await perform({ op: "forward", root, on: null, expect, branch: "main", remote: "--receive-pack=evil", remoteBranch: "main" });
  assert.match(forward.error, /does not appear to be a git repository/);

  const switched = await perform({ op: "switch", root, on: null, expect, branch: "--help" });
  assert.match(switched.error, /invalid reference/);
  assert.equal(git("rev-parse", "--abbrev-ref", "HEAD"), "main");
});

test("a stash that moved down the list is not the stash that was asked for", async (t) => {
  const { root, git, put, perform, fresh } = fixture(t);
  put("f.txt", "two\n");
  git("stash", "push", "-m", "Kept for later");
  const kept = git("stash", "list", "--format=%gd %H").split("\n")[0].split(" ");
  const expect = { ...fresh(), refs: [[kept[0], kept[1]]] };
  put("f.txt", "three\n");
  git("stash", "push", "-m", "Kept instead");

  const result = await perform({ op: "stash-apply", root, on: null, expect, ref: kept[0] });
  assert.match(result.error, /not what it was/);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});

test("a stash that does not exist is not applied", async (t) => {
  const { root, git, put, perform, fresh } = fixture(t);
  put("f.txt", "two\n");
  git("stash", "push", "-m", "Kept for later");

  const result = await perform({ op: "stash-apply", root, on: null, expect: fresh(), ref: "stash@{99}" });
  assert.match(result.error, /not a valid reference|only has 1 entries/);
  assert.equal(readFileSync(join(root, "f.txt"), "utf8"), "one\n");
});

test("a conflict is not staged or committed by a bulk write", async (t) => {
  const { root, exec, git, put, perform, fresh } = fixture(t);
  put("f.txt", "two\n");
  git("stash", "push", "-m", "Kept for later");
  put("f.txt", "three\n");
  git("add", "f.txt");
  exec("git", ["stash", "apply"]); // it conflicts, and nothing is "under way"
  assert.ok(git("ls-files", "--unmerged").trim());
  const expect = fresh();

  const staged = await perform({ op: "stage", root, on: null, expect });
  assert.match(staged.error, /in conflict/);
  const committed = await perform({ op: "commit", root, on: null, expect, message: "All of it", all: true });
  assert.match(committed.error, /in conflict/);
  assert.ok(git("ls-files", "--unmerged").trim());
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
});
