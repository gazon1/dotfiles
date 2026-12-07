// The file tools' shortcuts, checked against the keymap they live in: the terminal keeps its own
// bindings, and the tools' keys are the Linux-safe ones, not the upstream defaults.
//
// Two keymaps are read here. `keys.json` is what we write. `fixtures/herdr-keys.json` is what
// the running Herdr app made of it: every binding it parsed, with the section it read it in.
// The fixture is the app's own answer, taken from `keys()` in the app (a mod of its own wrote it
// down), so a binding the app would not take is caught here rather than on the keyboard.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const keys = JSON.parse(readFileSync(new URL("../../dot_config/herdr-app/keys.json", import.meta.url), "utf8"));
const app = JSON.parse(readFileSync(new URL("./fixtures/herdr-keys.json", import.meta.url), "utf8"));

// What Herdr does with a keypress: the most specific section that has the key wins. The
// sections, from the most specific: a mod's focused widget, the mod, the terminal, the
// layout that is shown, and the global one.
const resolve = (key, where) => {
  const sections = [];
  if (where.mod) {
    if (where.focus) sections.push(`mod:${where.mod} > ${where.focus}`);
    sections.push(`mod:${where.mod}`);
  }
  if (where.terminal) sections.push("terminal");
  if (where.layout) sections.push(`layout:${where.layout}`);
  sections.push("global");
  for (const section of sections) {
    const bound = keys[section]?.[key];
    if (bound) return { section, action: bound };
  }
  return null;
};

// The same, over the keymap the app made of keys.json.
const resolveApp = (key, where) => {
  const sections = [];
  if (where.mod) {
    if (where.focus) sections.push(`mod:${where.mod} > ${where.focus}`);
    sections.push(`mod:${where.mod}`);
  }
  if (where.terminal) sections.push("terminal");
  if (where.layout) sections.push(`layout:${where.layout}`);
  sections.push("global");
  for (const section of sections) {
    const found = app.find((k) => k.section === section && k.keys === key);
    if (found) return { section, action: found.action };
  }
  return null;
};

const CONTEXT = {
  terminal: { terminal: true },
  editorText: { mod: "file-editor" },
  editorInput: { mod: "file-editor", focus: "Input" },
  searchInput: { mod: "project-search", focus: "Input" },
  search: { mod: "project-search" },
};

test("the pane and terminal bindings the file tools would have taken are still there", () => {
  assert.equal(keys.global["ctrl-shift-e"], "pane.split:down");
  assert.equal(keys.terminal["ctrl-shift-f"], "terminal.search");
  assert.equal(keys.global["ctrl-shift-o"], "pane.split:right");
  assert.equal(keys.global["ctrl-shift-z"], "pane.zoom");
});

test("no global ctrl+z: the terminal keeps its job-control suspend", () => {
  for (const key of ["cmd-z", "ctrl-z"]) assert.equal(keys.global[key], undefined);
  assert.equal(keys.global["ctrl-alt-z"], "file-explorer.undo");
});

test("Go to File and Project Search are bound to keys nothing else uses", () => {
  assert.equal(keys.global["ctrl-alt-o"], "mod.open:go-to-file");
  assert.equal(keys.global["cmd-o"], undefined);
  assert.equal(keys.global["ctrl-alt-f"], "project-search.toggle");
  assert.equal(keys.global["cmd-shift-f"], undefined);
  assert.equal(keys.global.f4, "project-search.next");
  assert.equal(keys.global["shift-f4"], "project-search.prev");
});

test("Project Search answers in every context it is meant to answer in", () => {
  assert.equal(keys["mod:file-editor"]["ctrl-alt-f"], "file-editor.search-project");
  assert.equal(keys["mod:file-editor > Input"]["ctrl-alt-f"], "file-editor.search-project");
  assert.equal(keys["mod:project-search > Input"]["ctrl-alt-f"], "project-search.toggle");
  for (const section of ["mod:file-editor", "mod:file-editor > Input", "mod:project-search > Input"]) {
    assert.equal(keys[section]["cmd-shift-f"], undefined);
  }
});

test("Ctrl+Alt+F opens Search from the terminal, from the editor and from the search itself", () => {
  assert.deepEqual(resolve("ctrl-alt-f", CONTEXT.terminal), { section: "global", action: "project-search.toggle" });
  assert.deepEqual(resolve("ctrl-alt-f", CONTEXT.editorText), { section: "mod:file-editor", action: "file-editor.search-project" });
  assert.deepEqual(resolve("ctrl-alt-f", CONTEXT.editorInput), { section: "mod:file-editor > Input", action: "file-editor.search-project" });
  assert.deepEqual(resolve("ctrl-alt-f", CONTEXT.searchInput), { section: "mod:project-search > Input", action: "project-search.toggle" });
});

test("Ctrl+Z is the terminal's own, and nothing takes it", () => {
  for (const section of Object.keys(keys)) assert.equal(keys[section]["ctrl-z"], undefined, section);
  assert.equal(resolve("ctrl-z", CONTEXT.terminal), null);
});

test("Ctrl+Alt+Z undoes what the Explorer did, from the terminal too", () => {
  assert.deepEqual(resolve("ctrl-alt-z", CONTEXT.terminal), { section: "global", action: "file-explorer.undo" });
  assert.deepEqual(resolve("ctrl-alt-z", CONTEXT.editorText), { section: "global", action: "file-explorer.undo" });
});

test("F4 and Shift+F4 step through the results of the search", () => {
  assert.deepEqual(resolve("f4", CONTEXT.searchInput), { section: "global", action: "project-search.next" });
  assert.deepEqual(resolve("shift-f4", CONTEXT.searchInput), { section: "global", action: "project-search.prev" });
});

test("Ctrl+Shift+E splits the pane, in every context", () => {
  for (const where of Object.values(CONTEXT)) {
    assert.deepEqual(resolve("ctrl-shift-e", where), { section: "global", action: "pane.split:down" });
  }
});

test("the terminal keeps its own keys", () => {
  // In a terminal, the terminal's section wins: its keys are the program's.
  for (const [key, action] of Object.entries(keys.terminal)) {
    assert.deepEqual(resolve(key, CONTEXT.terminal), { section: "terminal", action });
  }
});

test("the app takes every binding of keys.json, in the section it was written in", () => {
  for (const [section, bindings] of Object.entries(keys)) {
    for (const [key, action] of Object.entries(bindings)) {
      const found = app.find((k) => k.section === section && k.keys === key);
      assert.deepEqual(found, { section, keys: key, action }, `${section} ${key}`);
    }
  }
});

test("the app's own keymap answers in every context the reviewer asked about", () => {
  // Terminal: Ctrl+Alt+F opens Search.
  assert.deepEqual(resolveApp("ctrl-alt-f", CONTEXT.terminal), { section: "global", action: "project-search.toggle" });
  // Editor text and editor input: Ctrl+Alt+F opens Search there too.
  assert.deepEqual(resolveApp("ctrl-alt-f", CONTEXT.editorText), { section: "mod:file-editor", action: "file-editor.search-project" });
  assert.deepEqual(resolveApp("ctrl-alt-f", CONTEXT.editorInput), { section: "mod:file-editor > Input", action: "file-editor.search-project" });
  // Search input: Ctrl+Alt+F toggles Search.
  assert.deepEqual(resolveApp("ctrl-alt-f", CONTEXT.searchInput), { section: "mod:project-search > Input", action: "project-search.toggle" });
  // Terminal: Ctrl+Z is nobody's, so the terminal keeps its job control.
  assert.equal(resolveApp("ctrl-z", CONTEXT.terminal), null);
  assert.deepEqual(app.filter((k) => k.keys === "ctrl-z"), []);
  // Terminal after a drag: Ctrl+Alt+Z undoes what the Explorer did.
  assert.deepEqual(resolveApp("ctrl-alt-z", CONTEXT.terminal), { section: "global", action: "file-explorer.undo" });
  // Search: F4 and Shift+F4 step through the results.
  assert.deepEqual(resolveApp("f4", CONTEXT.searchInput), { section: "global", action: "project-search.next" });
  assert.deepEqual(resolveApp("shift-f4", CONTEXT.searchInput), { section: "global", action: "project-search.prev" });
  // Any context: Ctrl+Shift+E splits the pane.
  for (const where of Object.values(CONTEXT)) {
    assert.deepEqual(resolveApp("ctrl-shift-e", where), { section: "global", action: "pane.split:down" });
  }
});
