// The Git Diff and the Git panel must name the same event: the diff says that the index moved,
// and the panel reads it to refresh itself at once instead of waiting for its next tick.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (mod, file) => readFileSync(new URL(`../../dot_config/herdr-app/mods/${mod}/${file}`, import.meta.url), "utf8");

test("the diff tells the panel that the index moved, under the name the panel reads", () => {
  const diff = read("git-diff", "main.js");
  const panel = read("git-panel-gpt", "main.js");
  const sent = diff.match(/const INDEX_CHANGED = "([^"]+)"/)?.[1];
  assert.ok(sent, "the diff has no event of its own");
  assert.ok(panel.includes(`shared("${sent}")`), `the panel does not read ${sent}`);
});
