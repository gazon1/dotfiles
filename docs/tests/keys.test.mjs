// The file tools' shortcuts, checked against the keymap they live in: the terminal keeps its own
// bindings, and the tools' keys are the Linux-safe ones, not the upstream defaults.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const keys = JSON.parse(readFileSync(new URL("../../dot_config/herdr-app/keys.json", import.meta.url), "utf8"));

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
