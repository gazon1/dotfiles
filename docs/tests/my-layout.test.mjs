// The layout that wires the file tools and the Git panel in: the panel's children, the
// always-mounted search helper that has to stay outside the hidden panel, the tab row of our
// own, and the agents list of our own.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const layout = JSON.parse(readFileSync(new URL("../../dot_config/herdr-app/layouts/my-layout.json", import.meta.url), "utf8"));

const find = (node, id) => {
  for (const child of node.children ?? []) {
    if (child.id === id) return child;
    const found = find(child, id);
    if (found) return found;
  }
  return null;
};

const panel = find(layout, "panel");
const stack = find(layout, "panel-body");
const child = id => stack.children.find(c => c.id === id);

test("the panel holds Files, Changes, Git and Search, and starts on Files", () => {
  assert.deepEqual(stack.children.map(c => c.id), ["files", "changes", "git", "search"]);
  assert.equal(stack.active, "files");
  // The files are our own Explorer, with the operations that are safe.
  assert.equal(child("files").content.mod, "file-explorer");
  // Changes are their own panel: what is not committed yet.
  assert.equal(child("changes").content.mod, "changes");
  // The Git panel is about the repository itself: its state, its commits, its pull requests.
  assert.equal(child("git").content.mod, "git-panel-gpt");
  assert.deepEqual(child("search").content.props.back, { stack: "panel-body", child: "files" });
  assert.equal(panel.hidden, true);
  assert.equal(panel.size.px, 368);
});

test("the search helper is mounted outside the panel, so the shortcut works while it is hidden", () => {
  const helper = find(layout, "search-keys");
  assert.equal(helper.content.mod, "project-search");
  assert.equal(helper.content.props.keys, true);
  assert.equal(helper.size.px, 0);
  assert.deepEqual(helper.content.props.show, { panel: "panel", stack: "panel-body", child: "search" });
  const inPanel = JSON.stringify(panel).includes("search-keys");
  assert.equal(inPanel, false);
});

test("the tab row is our own, so it can show a button for the Git panel too", () => {
  const tabs = find(layout, "tabs");
  assert.equal(tabs.content.mod, "github-tabs");
});

test("the sidebar's agents are our own list, which says the pull request of each agent", () => {
  const agents = find(layout, "agents");
  assert.equal(agents.content.mod, "my-agents");
  assert.equal(agents.size.weight, 1);
});

test("the editor is reached through the one editor: no second file-editor in the layout", () => {
  const mods = JSON.stringify(layout).match(/"mod": "[^"]+"/g) ?? [];
  assert.equal(mods.filter(m => m.includes("file-editor")).length, 0);
  assert.deepEqual(layout.link_handlers, ["editor-links"]);
});
