// The pull request of a branch, and the place of an agent in a worktree.
import test from "node:test";
import assert from "node:assert/strict";
import { parsePr, placeOf, cacheKey } from "./pr.js";

test("what GitHub says about a pull request is read", () => {
  assert.deepEqual(parsePr('{"number":8,"url":"https://github.com/gazon1/dotfiles/pull/8"}'),
    { number: 8, url: "https://github.com/gazon1/dotfiles/pull/8" });
});

test("what is not a pull request is no answer", () => {
  assert.equal(parsePr(""), null);
  assert.equal(parsePr("no pull requests found for branch"), null);
  assert.equal(parsePr('{"number":0,"url":"https://github.com/a/b/pull/0"}'), null);
  assert.equal(parsePr('{"number":8}'), null);
  assert.equal(parsePr('{"number":8,"url":"https://example.com/not/a/pull"}'), null);
});

test("the place of an agent is the folder and the branch of its pane", () => {
  const list = [{ address: "t2b", pane: "p1" }, { address: "srv/t9", pane: "p2" }];
  const panes = [
    { pane: "p1", cwd: "/home/max/.herdr/worktrees/chezmoi/5-6-7", branch: "5-6-7" },
    { pane: "p2", cwd: "/home/max/orca/chatgpt-use", branch: "70-71-72" },
  ];
  const places = placeOf(list, panes);
  assert.deepEqual(places.get("t2b"), { cwd: "/home/max/.herdr/worktrees/chezmoi/5-6-7", branch: "5-6-7", machine: null });
  assert.deepEqual(places.get("srv/t9"), { cwd: "/home/max/orca/chatgpt-use", branch: "70-71-72", machine: "srv" });
});

test("an agent without a pane, or without a folder, is nowhere", () => {
  const places = placeOf([{ address: "t1", pane: "p1" }], [{ pane: "p2", cwd: "/tmp", branch: "main" }]);
  assert.equal(places.size, 0);
  assert.equal(placeOf([{ address: "t1", pane: "p1" }], [{ pane: "p1", cwd: null }]).size, 0);
});

test("one worktree on two branches is two answers", () => {
  assert.notEqual(cacheKey("/tmp/a", "one"), cacheKey("/tmp/a", "two"));
  assert.notEqual(cacheKey("/tmp/a", "one"), cacheKey("/tmp/b", "one"));
  assert.equal(cacheKey("/tmp/a", "one"), cacheKey("/tmp/a", "one"));
});
