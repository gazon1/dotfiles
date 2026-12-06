// The Explorer's right-click menu: what it offers for a file, and what it leaves out when the
// installed git-diff cannot show it.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const source = name => new URL(`../../dot_config/herdr-app/mods/file-explorer/${name}.js`, import.meta.url);

const host = { focused: () => ({ pane: "terminal", tab: "tab" }), panes: () => [], setShared() {}, run() {} };
const ops = { ...functionsFrom(source("ops"), host, ["openPane", "base", "parent", "within", "under"]), canShare: () => false, canTrash: () => false };
const { rows } = functionsFrom(source("menu"), { ops, external: { choices: () => [], isReveal: () => false } }, ["rows"]);

// The menu of a file git has: it changed, so there is a diff, and it is tracked, so it has a
// history.
const menu = {
  path: "src/story.txt", dir: false, tab: "tab", root: "/project",
  diff: { root: "/project", path: "src/story.txt", group: "unstaged" },
  history: { root: "/project", path: "src/story.txt" },
};
const labels = (diff, history) => Array.from(rows(menu, null, diff, history)).filter(row => row.act).map(row => row.label);

test("a file's diff is offered when the diff pane is installed", () => {
  assert.ok(labels(true, false).includes("Open Diff"));
  assert.deepEqual(labels(false, false).includes("Open Diff"), false);
});

test("a file's history is offered only when the diff pane can show one", () => {
  // A git-diff with its own history module (the one upstream added it to) can show it.
  assert.ok(labels(true, true).includes("Open History"));
  // The git-diff this repository keeps cannot: the entry is left out, not opened in error.
  assert.deepEqual(labels(true, false).includes("Open History"), false);
});

