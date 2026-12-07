// The three tools and the one editor of this repository talk through shared state: a tool
// leaves a request, the editor takes it. The names of that talk are the contract between the
// upstream packages and the editor this repository owns.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { functionsFrom } from "./mod-view.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const OPS = "../../dot_config/herdr-app/mods/file-explorer/ops.js";

// The shared state the host keeps, and what the app is told to do.
let shared = {}, ran = [];
const host = {
  exec: () => Promise.resolve({ code: 127, stdout: "", stderr: "" }),
  focused: () => ({ pane: 1, tab: "tab-1" }),
  panes: () => [{ pane: 1, tab: "tab-1", mod: "terminal" }],
  run: (cmd, args) => { ran.push([cmd, args]); },
  shared: (key) => shared[key],
  setShared: (key, value) => { shared[key] = value; },
  window: () => null,
};
const { openPane } = functionsFrom(new URL(OPS, import.meta.url), host, ["openPane"]);

test("the Explorer opens a file in the one editor, through the shared request", () => {
  shared = {}; ran = [];
  openPane("file-editor", "tab-1", { path: "/home/max/a.txt", on: null });
  const request = shared["file-editor.open"];
  assert.equal(request.path, "/home/max/a.txt");
  assert.equal(request.tab, "tab-1");
  assert.ok(request.at > 0);
  // The pane that is split is the editor's own, in the tab that is focused.
  assert.equal(ran.at(-1)[0], "pane.split");
  assert.equal(ran.at(-1)[1].mod, "file-editor");
  assert.equal(ran.at(-1)[1].props.tab, "tab-1");
});

test("the editor that is already there is used: no second editor is made", () => {
  shared = {}; ran = [];
  host.panes = () => [{ pane: 1, tab: "tab-1", mod: "terminal" }, { pane: 2, tab: "tab-1", mod: "file-editor" }];
  try {
    openPane("file-editor", "tab-1", { path: "/home/max/a.txt", on: null });
  } finally { host.panes = () => [{ pane: 1, tab: "tab-1", mod: "terminal" }]; }
  assert.equal(ran.at(-1)[0], "pane.focus");
  assert.equal(ran.at(-1)[1].pane, 2);
});

test("the one editor answers the three requests the tools send it", () => {
  const editor = read("../../dot_config/herdr-app/mods/file-editor/main.js");
  for (const key of ["file-editor.open", "file-editor.moved", "file-editor.shown"]) {
    assert.ok(editor.includes(key), `the editor does not answer ${key}`);
  }
});

test("the tools ask the one editor the same way", () => {
  for (const mod of ["file-explorer", "project-search", "go-to-file"]) {
    const source = read(`../../dot_config/herdr-app/mods/${mod}/main.js`);
    assert.ok(source.includes('"file-editor"'), `${mod} does not know the editor`);
    assert.ok(source.includes("EDITOR}.open") || source.includes("openPane(EDITOR"), `${mod} does not open a file in the editor`);
    if (mod !== "project-search") {
      assert.ok(source.includes("EDITOR}.shown"), `${mod} does not read what the editor shows`);
    }
  }
});

test("the three tools ask the editor for a file and for the machine it is on", () => {
  for (const mod of ["file-explorer", "project-search", "go-to-file"]) {
    const source = read(`../../dot_config/herdr-app/mods/${mod}/main.js`);
    // The Search and Go to File leave the request themselves; the Explorer asks through the
    // operations of its mod, which leave the very same request.
    const at = Math.max(source.indexOf("setShared(`${EDITOR}.open`"), source.indexOf("openPane(EDITOR"));
    assert.ok(at >= 0, `${mod} does not ask the editor to open a file`);
    const near = source.slice(at, at + 300);
    assert.ok(near.includes("path:"), `${mod} does not say what file to open`);
    assert.ok(near.includes("on:"), `${mod} does not say what machine the file is on`);
  }
});

test("the editor saves a file on another machine through the save of the protocol", () => {
  const editor = read("../../dot_config/herdr-app/mods/file-editor/main.js");
  // A file on this machine is saved by the app; a file on another machine is saved by the
  // script of the protocol, which is the same one the search uses.
  assert.ok(editor.includes("writeTextFile(d.path, text, d.base)"), "the editor does not save a file of this machine through the app");
  assert.ok(editor.includes("remote.write(d.path, d.on, text, d.base)"), "the editor does not save a file of another machine through the protocol");
});
