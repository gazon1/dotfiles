// The codex-router free-model merge is a chezmoi modify_ script: it reads the
// installed user-models.json on stdin (empty on a first run) and prints the
// merged document. These tests run the real script with an isolated HOME.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = join(root, "dot_codex", "codex-router", "modify_user-models.json");

function run(input) {
  const home = mkdtempSync(join(tmpdir(), "router-free-models-"));
  const result = spawnSync("sh", [script], { input, encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const upstreams = (doc) => doc.models.map((m) => m.upstreamModel);
const FREE = [
  "stealth/glyph-cluster:free",
  "recursive/flint-v1.1:free",
  "reflection/beam-contributor:free",
  "subquadratic/subq-savant-1.4:free",
  "meta/muse-ember-1.1:free",
];

test("adds every free model to an empty file", () => {
  const doc = run("");
  assert.deepEqual(upstreams(doc).sort(), [...FREE].sort());
  const savant = doc.models.find((m) => m.upstreamModel === "subquadratic/subq-savant-1.4:free");
  assert.equal(savant.slug, "commandcode/subquadratic/subq-savant-1.4:free");
  assert.equal(savant.contextWindow, 4194304);
  assert.equal(savant.autoCompact, 3774873);
  assert.equal(savant.isFree, true);
  assert.equal(savant.defaultEffort, "high");
  // Goals only work on the native Responses route, so every free model must
  // declare it explicitly instead of inheriting the provider's chat default.
  assert.equal(savant.endpoint.protocol, "openai-responses");
  assert.equal(savant.endpoint.baseUrl, "https://api.commandcode.ai/provider/v1");
  assert.equal(savant.endpoint.credential.file, "commandcode-api-key.secret");
});

test("keeps unrelated entries and replaces a stale free entry in place", () => {
  const existing = JSON.stringify({ version: 1, models: [
    { upstreamModel: "other/model", slug: "commandcode/other/model", priority: 1 },
    { upstreamModel: "recursive/flint-v1.1:free", slug: "stale", priority: 2 },
  ] });
  const doc = run(existing);
  assert.equal(doc.models.filter((m) => m.upstreamModel === "recursive/flint-v1.1:free").length, 1);
  assert.equal(doc.models.find((m) => m.upstreamModel === "recursive/flint-v1.1:free").displayName,
    "Flint 1.1 (FREE)");
  assert.deepEqual(doc.models[0], { upstreamModel: "other/model", slug: "commandcode/other/model", priority: 1 });
  assert.equal(doc.models.length, 1 + FREE.length);
});

test("is idempotent", () => {
  const once = JSON.stringify(run(""));
  const twice = JSON.stringify(run(once));
  assert.equal(twice, once);
});

test("survives malformed input instead of dropping the free models", () => {
  const doc = run("{ not json");
  assert.deepEqual(upstreams(doc).sort(), [...FREE].sort());
});
