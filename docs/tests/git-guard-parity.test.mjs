// The panel and the diff keep the same guard: both refuse a write that was based on a
// checkout, a branch or a ref that is no longer there.
//
// A mod's files are its own, so the file is kept in both mods rather than imported across
// them. This test is what keeps the two copies the same file.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = new URL("../../dot_config/herdr-app/mods/git-panel-gpt/git-guard.js", import.meta.url);
const diff = new URL("../../dot_config/herdr-app/mods/git-diff/git-guard.js", import.meta.url);

test("the panel and the diff keep the same guard", () => {
  assert.equal(readFileSync(panel, "utf8"), readFileSync(diff, "utf8"));
});
