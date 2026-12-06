// The state of the panel: what it says about GitHub, and what it keeps of an
// answer that came back too late.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {}, ["chatKey", "chatOf", "readChats", "mergeChats", "pruneChats", "readGone", "mergeGone", "applyGone", "WEEK", "KEY", "GONE_KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl"]);

function storage() {
  const store = {};
  return {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
    key: (i) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

const panel = (o = {}) => {
  const mod = view(main, {
    hub: o.hub ?? {}, chat, browser, localStorage: storage(),
    settings: () => ({}), exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  });
  Object.assign(mod, {
    root: "/w", on: null, heads: [], remotes: [], status: { branch: "feature/x" },
    hub: null, chats: {}, gone: {},
  });
  return mod;
};

test("a failed read of the runs does not say that nothing is running", async () => {
  const mod = panel({
    hub: {
      repo: async () => ({ name: "o/r", url: "https://github.com/o/r" }),
      read: async () => ({
        prs: { status: "ok", data: [], complete: true }, merged: { status: "ok", data: [] },
        runs: { status: "error", error: "gh is not logged in", data: {} },
        releases: { status: "ok", data: [] }, running: false,
      }),
    },
  });
  // What was known before: a workflow was under way.
  mod.hub = { repo: { name: "o/r" }, running: true };
  const { cx, settle } = events();
  mod.readHub(cx);
  await settle();
  assert.equal(mod.hub.running, true, "the last known state is kept");
  assert.equal(mod.hub.runs.status, "error", "the failed part says so");
});

test("an answer about the merged pull request that came back too late is dropped", async () => {
  let open = null;
  const gate = new Promise((resolve) => { open = resolve; });
  const mod = panel({
    hub: {
      mergedOf: (list, branch, sha) => list.find((p) => p.branch === branch && p.oid === sha) ?? null,
      mergedOfBranch: async () => { await gate; return []; },
    },
  });
  mod.heads = [{ name: "feature/x", sha: "sha1" }];
  mod.status = { branch: "feature/x" };
  const { cx, settle } = events();
  const first = mod.readMerged(cx);
  // The branch changes while the answer is on its way.
  mod.heads = [{ name: "other", sha: "sha2" }];
  mod.status = { branch: "other" };
  const second = mod.readMerged(cx);
  open();
  await Promise.all([first, second]);
  assert.equal(mod.merged.branch, "other", "the answer of the branch that is shown now is kept");
});
