// Git is the authority on what a branch may be called: the mod asks it, and takes its answer.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { branchName, branchProblem } from "./util.js";

// git as the mod runs it: the same program, the same answer.
const exec = (command, args, { cwd } = {}) => {
  const r = spawnSync(command, args, { cwd, encoding: "utf8" });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

test("the name the mod suggests for an issue is one git accepts", async () => {
  assert.equal(await branchProblem(exec, branchName({ number: 123, title: "Improve synchronization" })), "");
  assert.equal(await branchProblem(exec, "feature/123-some-issue"), "");
});

test("a name git refuses is refused, in git's words", async () => {
  assert.match(await branchProblem(exec, "has space"), /not a valid branch name/);
  assert.match(await branchProblem(exec, "-leading"), /not a valid branch name/);
  assert.match(await branchProblem(exec, "a..b"), /not a valid branch name/);
});

test("an empty name is a missing name", async () => {
  assert.equal(await branchProblem(exec, ""), "Type a branch name.");
  assert.equal(await branchProblem(exec, "   "), "Type a branch name.");
});

test("a name with a space around it is not the name that is checked", async () => {
  // What is checked must be what is used: git would be asked for " feature/x ".
  assert.match(await branchProblem(exec, " feature/x "), /cannot begin or end with a space/);
});
