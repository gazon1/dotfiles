// The tab row's panel buttons: they follow the layout's panel stack, so a panel that is not
// there gets no button, and a panel that is there gets one.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "./mod-view.mjs";

const source = new URL("../../dot_config/herdr-app/mods/github-tabs/main.js", import.meta.url);
const tabs = functionsFrom(source,
  { View: class {} }, ["panelChoice"]);

test("every panel of the stack gets a button", () => {
  const { shown } = tabs.panelChoice(["files", "changes", "git", "search", "timeline", "todo"], null);
  assert.deepEqual([...shown], ["files", "changes", "git", "timeline", "todo"]);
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
  assert.deepEqual([...shown], ["files", "changes", "git", "timeline", "todo"]);
});

test("the Timeline and the To-do get a button of their own", () => {
  const { shown } = tabs.panelChoice(["timeline", "todo"], null);
  assert.deepEqual([...shown], ["timeline", "todo"]);
});

test("a panel button selects the child of the stack and shows the panel", () => {
  const commands = [];
  const row = view(source, {
    View: class {},
    ScrollHandle: { new: () => ({}) },
    run: (name, args) => commands.push([name, args]),
  });
  const cx = { timer: { after: () => {} }, notify: () => {} };
  row.showPanel("timeline", cx);
  row.showPanel("todo", cx);
  // The commands the app runs, in the order they are run: the child of the
  // stack is selected, and the panel is shown.
  assert.equal(JSON.stringify(commands), JSON.stringify([
    ["layout.select", { stack: "panel-body", child: "timeline" }],
    ["layout.show", { id: "panel" }],
    ["layout.select", { stack: "panel-body", child: "todo" }],
    ["layout.show", { id: "panel" }],
  ]));
});
