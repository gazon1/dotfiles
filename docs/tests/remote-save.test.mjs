// The save of a file on another machine is one script, and it is in two places: the file
// explorer and the project search save a file the same way. Both copies are run through the
// same suite, and a test says that they are the same script, so that they cannot drift apart.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { remoteSuite } from "./remote-suite.mjs";

const SEARCH = new URL("../../dot_config/herdr-app/mods/project-search/remote.js", import.meta.url);
const EDITOR = new URL("../../dot_config/herdr-app/mods/file-editor/remote.js", import.meta.url);

remoteSuite(SEARCH, "the save of the project search");
remoteSuite(EDITOR, "the save of the file editor");

const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));
const host = {
  appHome: () => APP,
  readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
};
// Each mod is read with a host of its own: the host keeps what the mod declares.
const scriptOf = (url) => functionsFrom(url, { ...host }, ["script"]).script();

test("the two copies of the save are the same script", () => {
  const one = readFileSync(new URL("../../dot_config/herdr-app/mods/file-editor/remote.sh", import.meta.url), "utf8");
  const two = readFileSync(new URL("../../dot_config/herdr-app/mods/project-search/remote.sh", import.meta.url), "utf8");
  assert.equal(one, two);
});

test("each mod reads the script of its own", async () => {
  const one = await scriptOf(SEARCH);
  const two = await scriptOf(EDITOR);
  assert.equal(one, readFileSync(new URL("../../dot_config/herdr-app/mods/project-search/remote.sh", import.meta.url), "utf8"));
  assert.equal(two, readFileSync(new URL("../../dot_config/herdr-app/mods/file-editor/remote.sh", import.meta.url), "utf8"));
});

test("the script of the save is shell that parses", () => {
  for (const url of [
    new URL("../../dot_config/herdr-app/mods/file-editor/remote.sh", import.meta.url),
    new URL("../../dot_config/herdr-app/mods/project-search/remote.sh", import.meta.url),
  ]) {
    const done = spawnSync("sh", ["-n", fileURLToPath(url)], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
  }
});
