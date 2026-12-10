import test from "node:test";
import assert from "node:assert/strict";
const mod = () => import(new URL("./shared-state.js", import.meta.url));

test("consumer accepts new target after return", async () => {
  const { acceptPublication } = await mod();
  const a25 = { identity: { root: "/a", dir: "/a/.git", common: "/a/.git", dirId: "1:1", commonId: "1:2", on: null }, epoch: 1, generation: 25 };
  const b1 = { identity: { root: "/b", dir: "/b/.git", common: "/b/.git", dirId: "2:1", commonId: "2:2", on: null }, epoch: 2, generation: 1 };
  const a1 = { identity: { root: "/a", dir: "/a/.git", common: "/a/.git", dirId: "1:1", commonId: "1:2", on: null }, epoch: 3, generation: 1 };
  assert.equal(acceptPublication(a25, b1), true);
  assert.equal(acceptPublication(b1, a1), true);
});