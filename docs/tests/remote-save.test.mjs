// The save of a file on another machine is one script: the file editor and the project
// search save a file the same way, and there is one script of it, in the home of the app.
// Both mods are run through the same suite, so that neither of them can drift away from it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { remoteSuite } from "./remote-suite.mjs";

const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/remote.js", import.meta.url);
const EDITOR = new URL("../../dot_config/herdr-app/mods/file-editor/remote.js", import.meta.url);
const SCRIPT = new URL("../../dot_config/herdr-app/remote-save.sh", import.meta.url);

remoteSuite(SEARCH, "the save of the project search");
remoteSuite(EDITOR, "the save of the file editor");

const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));
const host = {
  appHome: () => APP,
  readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
};
// Each mod is read with a host of its own: the host keeps what the mod declares.
const scriptOf = (url) => functionsFrom(url, { ...host }, ["script"]).script();

test("each mod reads the one script of the save", async () => {
  const one = await scriptOf(SEARCH);
  const two = await scriptOf(EDITOR);
  assert.equal(one, readFileSync(SCRIPT, "utf8"));
  assert.equal(two, readFileSync(SCRIPT, "utf8"));
});

test("the script of the save is shell that parses", () => {
  const done = spawnSync("sh", ["-n", fileURLToPath(SCRIPT)], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
});
