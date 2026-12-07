// The layout that wires the file tools and the Git panel in: the panel's children, the
// always-mounted search helper that has to stay outside the hidden panel, the tab row of our
// own, and the agents list of our own.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const layouts = new URL("../../dot_config/herdr-app/layouts/", import.meta.url);
const layout = JSON.parse(readFileSync(new URL("my-layout.json", layouts), "utf8"));
const edited = JSON.parse(readFileSync(new URL("main-edited.json", layouts), "utf8"));
const main = JSON.parse(readFileSync(new URL("main.json", layouts), "utf8"));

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

test("there is one Git panel in this tree, and it is the one the layout shows", () => {
  // A copy of the app's own git-panel was here too; it was a second client to keep in step.
  const mods = readdirSync(new URL("../../dot_config/herdr-app/mods/", import.meta.url));
  assert.equal(mods.filter(m => m.startsWith("git-panel")).join(), "git-panel-gpt");
  assert.equal(child("git").content.mod, "git-panel-gpt");
});

test("the edited main layout shows the same Git panel, and nothing else of it changed", () => {
  assert.equal(find(edited, "changes").content.mod, "git-panel-gpt");
  // The rest of that layout is the app's own main layout: only the panel in it is ours.
  const copy = structuredClone(edited);
  find(copy, "changes").content.mod = "changes";
  assert.deepEqual(copy, main);
  // The removed mod is in no layout of ours.
  for (const name of ["my-layout.json", "main-edited.json"]) {
    const text = readFileSync(new URL(name, layouts), "utf8");
    assert.equal(/"mod": "git-panel"/.test(text), false, name + " names the removed mod");
  }
});
