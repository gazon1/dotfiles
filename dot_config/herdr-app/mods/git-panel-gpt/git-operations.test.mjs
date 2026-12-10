import test from "node:test";
import assert from "node:assert/strict";

const mod = () => import(new URL("./git.js", import.meta.url));

test("operation builder returns argv for fetch", async () => {
  const { operation } = await mod();
  const r = operation({ op: "fetch", root: "/r", on: null });
  assert.equal(r.op, "env");
  assert.deepEqual(r.args, ["GIT_TERMINAL_PROMPT=0", "git", "fetch", "--all", "--prune"]);
});

test("operation builder keeps paths literal", async () => {
  const { operation } = await mod();
  const r = operation({ op: "stage", root: "/r", on: null, paths: ["a b.txt", "-dash.txt"] });
  assert.equal(r.command, "git");
  assert.deepEqual(r.args, ["--literal-pathspecs", "add", "-A", "--", "a b.txt", "-dash.txt"]);
});

test("operation builder handles commit with all", async () => {
  const { operations } = await mod();
  const r = operations({ op: "commit", root: "/r", on: null, message: "msg", all: true });
  assert.equal(r.length, 2);
  assert.deepEqual(r[0].args, ["--literal-pathspecs", "add", "-A"]);
  assert.deepEqual(r[1].args, ["--literal-pathspecs", "commit", "-m", "msg"]);
});

test("operation builder returns null for unknown", async () => {
  const { operation } = await mod();
  assert.equal(operation({ op: "nope" }), null);
});

test("stash builder uses stash push", async () => {
  const { operation } = await mod();
  const r = operation({ op: "stash", root: "/r", on: null, message: "m" });
  assert.equal(r.command, "git");
  assert.deepEqual(r.args, ["stash", "push", "--include-untracked", "-m", "m"]);
});

test("diff hunk staging describes apply", async () => {
  const diff = await import(new URL("../git-diff/diff.js", import.meta.url));
  const r = diff.stageHunkOperation("PATCH", true);
  assert.equal(r.command, "sh");
  assert.equal(r.args[0], "-c");
  assert.equal(r.args[3], "PATCH");
  assert.equal(r.args[4], "--reverse");
});