// The tab row's panel buttons: they follow the layout's panel stack, so a panel that is not
// there gets no button, and a panel that is there gets one.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "./mod-view.mjs";

const tabs = functionsFrom(new URL("../../dot_config/herdr-app/mods/github-tabs/main.js", import.meta.url),
  { View: class {} }, ["panelChoice"]);

test("every panel of the stack gets a button", () => {
  const { shown } = tabs.panelChoice(["files", "changes", "git", "search"], null);
  assert.deepEqual([...shown], ["files", "changes", "git"]);
});

test("a panel that is not in the stack gets no button", () => {
  const { shown } = tabs.panelChoice(["files", "changes"], null);
  assert.deepEqual([...shown], ["files", "changes"]);
});

test("Search is kept as a choice even when the tab row has no button for it", () => {
  const { enabled, shown } = tabs.panelChoice(["files", "changes", "git"], ["files", "changes", "search"]);
  assert.ok(enabled.includes("search"));
  assert.deepEqual([...shown], ["files", "changes", "git"]);
});

test("a stack that is not shown does not hide the panels", () => {
  const { shown } = tabs.panelChoice([], null);
  assert.deepEqual([...shown], ["files", "changes", "git"]);
});
