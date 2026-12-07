// The contract the guard keeps: a write only happens in the checkout, on the branch and on the
// refs that were on the screen when it was asked for.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";
import { repo } from "../../../../docs/tests/git-repo.mjs";

const source = name => new URL(`./${name}.js`, import.meta.url);

function fixture(t) {
  const { root, exec, git, put } = repo(t, "git-panel-guard");
  put("f.txt", "one\n");
  git("add", "-A");
  git("commit", "-m", "First");
  const { guard, probe } = functionsFrom(source("git-guard"), { exec }, ["guard", "probe"]);
  const at = args => exec("git", args, { cwd: root });
  const expect = { branch: "main", refs: [["HEAD", git("rev-parse", "HEAD")]] };
  return { root, exec, git, put, guard, probe, at, expect };
}

test("a checkout that is gone refuses a write", async (t) => {
  const { root, guard, probe, at, expect } = fixture(t);
  rmSync(root, { recursive: true, force: true });
  assert.equal(await probe(root, null), null);
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a path that is no longer a Git checkout refuses a write", async (t) => {
  const { root, guard, at, expect } = fixture(t);
  rmSync(join(root, ".git"), { recursive: true, force: true });
  assert.match(await guard(root, null, at, expect), /no longer the same Git checkout/);
});

test("a checkout that was replaced by another repository refuses a write", async (t) => {
  const { root, exec, guard, at, expect } = fixture(t);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  exec("git", ["init", "-b", "main"], { cwd: root });
  exec("git", ["commit", "--allow-empty", "-m", "Another repository"], { cwd: root });
  assert.match(await guard(root, null, at, expect), /not what it was/);
});

test("a branch that changed refuses a write", async (t) => {
  const { root, git, guard, at } = fixture(t);
  git("checkout", "-b", "other");
  assert.match(await guard(root, null, at, { branch: "main" }), /branch changed/);
});

test("a ref that moved refuses a write", async (t) => {
  const { root, git, guard, at, expect } = fixture(t);
  git("commit", "--allow-empty", "-m", "Second");
  assert.match(await guard(root, null, at, expect), /HEAD is not what it was/);
});

test("a detached HEAD is a branch of its own", async (t) => {
  const { root, git, guard, at } = fixture(t);
  git("checkout", "--detach");
  assert.equal(await guard(root, null, at, { branch: null }), null);
  assert.match(await guard(root, null, at, { branch: "main" }), /branch changed/);
});

const UNDER_WAY = {
  "MERGE_HEAD": /Merge in progress/,
  "CHERRY_PICK_HEAD": /Cherry-pick in progress/,
  "REVERT_HEAD": /Revert in progress/,
  "BISECT_LOG": /Bisect in progress/,
};

for (const [file, said] of Object.entries(UNDER_WAY)) {
  test(`${file} under way refuses a write`, async (t) => {
    const { root, guard, at, expect } = fixture(t);
    writeFileSync(join(root, ".git", file), "");
    assert.match(await guard(root, null, at, expect), said);
  });
}

for (const folder of ["rebase-merge", "rebase-apply"]) {
  test(`${folder} under way refuses a write`, async (t) => {
    const { root, guard, at, expect } = fixture(t);
    mkdirSync(join(root, ".git", folder));
    assert.match(await guard(root, null, at, expect), /Rebase in progress/);
  });
}

test("a read is not refused by an operation under way", async (t) => {
  const { root, guard, at, expect } = fixture(t);
  writeFileSync(join(root, ".git", "MERGE_HEAD"), "");
  assert.equal(await guard(root, null, at, expect, false), null);
});
