import test from "node:test";
import assert from "node:assert/strict";
const mod = () => import(new URL("./shared-state.js", import.meta.url));

function id(n) { return { root: `/r${n}`, dir: `/r${n}/.git`, common: `/r${n}/.git`, dirId: `${n}:1`, commonId: `${n}:2`, on: null }; }

test("initial publication accepted", async () => {
  const { acceptPublication } = await mod();
  assert.equal(acceptPublication(null, { identity: id(1), epoch: 1, generation: 1 }), true);
});

test("stale generation rejected", async () => {
  const { acceptPublication } = await mod();
  const cur = { identity: id(1), epoch: 1, generation: 5 };
  assert.equal(acceptPublication(cur, { identity: id(1), epoch: 1, generation: 3 }), false);
});

test("newer generation accepted", async () => {
  const { acceptPublication } = await mod();
  const cur = { identity: id(1), epoch: 1, generation: 5 };
  assert.equal(acceptPublication(cur, { identity: id(1), epoch: 1, generation: 6 }), true);
});

test("target change resets generation and is accepted (regression)", async () => {
  const { acceptPublication } = await mod();
  const a25 = { identity: id(1), epoch: 1, generation: 25 };
  const b1 = { identity: id(2), epoch: 2, generation: 1 };
  assert.equal(acceptPublication(a25, b1), true);
  // returning to A with epoch 3, generation 1 must be accepted despite 1 < 25
  const a1 = { identity: id(1), epoch: 3, generation: 1 };
  assert.equal(acceptPublication(b1, a1), true);
});

test("same identity lower epoch rejected", async () => {
  const { acceptPublication } = await mod();
  const cur = { identity: id(1), epoch: 2, generation: 5 };
  assert.equal(acceptPublication(cur, { identity: id(1), epoch: 1, generation: 10 }), false);
});

test("equal generation republish accepted only if newer timestamp", async () => {
  const { acceptPublication } = await mod();
  const cur = { identity: id(1), epoch: 1, generation: 5, publishedAt: 100 };
  assert.equal(acceptPublication(cur, { identity: id(1), epoch: 1, generation: 5, publishedAt: 200 }), true);
  assert.equal(acceptPublication(cur, { identity: id(1), epoch: 1, generation: 5, publishedAt: 50 }), false);
});

test("null incoming rejected", async () => {
  const { acceptPublication } = await mod();
  assert.equal(acceptPublication(null, null), false);
});
test("same epoch with a different identity is rejected", async () => {
  const { acceptPublication } = await mod();
  const cur = { identity: id(1), epoch: 1, generation: 5 };
  assert.equal(acceptPublication(cur, { identity: id(2), epoch: 1, generation: 6 }), false);
});
