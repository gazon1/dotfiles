import test from "node:test";
import assert from "node:assert/strict";

const mod = () => import(new URL("./git.js", import.meta.url));

test("operation builder returns argv for fetch", async () => {
  const { buildOperation } = await mod();
  const r = buildOperation({ op: "fetch", root: "/r", on: null });
  assert.equal(r.command, "env");
  assert.deepEqual(r.args, ["GIT_TERMINAL_PROMPT=0", "git", "fetch", "--all", "--prune"]);
});

test("operation builder keeps paths literal", async () => {
  const { buildOperation } = await mod();
  const r = buildOperation({ op: "stage", root: "/r", on: null, paths: ["a b.txt", "-dash.txt"] });
  assert.equal(r.command, "git");
  assert.deepEqual(r.args, ["--literal-pathspecs", "add", "-A", "--", "a b.txt", "-dash.txt"]);
});

test("buildOperations handles commit with all", async () => {
  const { buildOperations } = await mod();
  const r = buildOperations({ op: "commit", root: "/r", on: null, message: "msg", all: true });
  assert.equal(r.steps.length, 2);
  assert.deepEqual(r.steps[0].args, ["--literal-pathspecs", "add", "-A"]);
  assert.deepEqual(r.steps[1].args, ["--literal-pathspecs", "commit", "-m", "msg"]);
});

test("operation builder returns null for unknown", async () => {
  const { buildOperation } = await mod();
  assert.equal(buildOperation({ op: "nope" }), null);
});

test("stash builder uses stash push", async () => {
  const { buildOperation } = await mod();
  const r = buildOperation({ op: "stash", root: "/r", on: null, message: "m" });
  assert.equal(r.command, "git");
  assert.deepEqual(r.args, ["stash", "push", "--include-untracked", "-m", "m"]);
});

test("diff hunk staging describes apply", async () => {
  const diff = await import(new URL("../git-diff/diff.js", import.meta.url));
  const r = diff.buildStageHunkOperation("PATCH", true);
  assert.equal(r.steps[0].command, "sh");
  assert.equal(r.steps[0].args[0], "-c");
  assert.equal(r.steps[0].args[3], "PATCH");
  assert.equal(r.steps[0].args[4], "--reverse");
});

test("buildOperations returns null for unknown", async () => {
  const { buildOperations } = await mod();
  assert.equal(buildOperations({ op: "nope" }), null);
});