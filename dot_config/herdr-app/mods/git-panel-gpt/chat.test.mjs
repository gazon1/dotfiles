// The chat of a pull request is remembered, reused for the next review of that pull
// request, and forgotten when it is a week old or the pull request is closed.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {},
  ["chatKey", "chatOf", "readChats", "mergeChats", "pruneChats", "readGone", "mergeGone", "applyGone", "WEEK", "KEY", "GONE_KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl"]);
const hub = functionsFrom(new URL("./hub.js", import.meta.url), {}, ["prLink", "mergedOf"]);

// The storage of the browser, for one test.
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

// A panel on one pull request, with the calls it makes to the browser recorded.
function panel(calls, o = {}) {
  const state = {};
  const store = o.storage ?? storage();
  const mod = view(main, {
    hub: o.hub ?? hub, chat, browser, localStorage: store,
    settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      if (o.onCall) await o.onCall(state.mod, cmd, args);
      if (args.includes("url") || args[args.length - 2] === "url") return { code: 0, stdout: "✓ https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  state.mod = mod;
  const repo = o.repo ?? "o/r", number = o.pr ?? 7, branch = o.branch ?? "feature/x";
  Object.assign(mod, {
    root: "/w", heads: [{ name: branch, sha: "abc" }], status: { branch }, remotes: [],
    hub: { repo: { name: repo, url: `https://github.com/${repo}`, defaultBranch: "main" },
      prs: { status: "ok", complete: true, data: [{ branch, number, url: `https://github.com/${repo}/pull/${number}` }] } },
    chats: o.chats ?? {},
    gone: chat.readGone(store),
  });
  mod.store = store;
  return mod;
}

test("a chat belongs to a pull request, or to a branch when there is none", () => {
  assert.equal(chat.chatKey("o/r", { number: 7 }, "feature/x"), "o/r#7");
  assert.equal(chat.chatKey("o/r", null, "feature/x"), "o/r@feature/x");
  assert.equal(chat.chatKey(null, { number: 7 }, "feature/x"), null);
});

test("what is stored is only believed when it is what it should be", () => {
  const store = storage();
  // A damaged store is no chats at all.
  store.setItem(chat.KEY, "{not json");
  assert.equal(Object.keys(chat.readChats(store)).length, 0);
  store.setItem(chat.KEY, "[1,2,3]");
  assert.equal(Object.keys(chat.readChats(store)).length, 0);
  store.setItem(chat.KEY, JSON.stringify({ "o/r#7": { url: "u", at: 5, repo: "o/r", pr: 7 }, "o/r#8": 5 }));
  const kept = chat.readChats(store);
  assert.equal(Object.keys(kept).join(" "), "o/r#7");
  assert.equal(kept["o/r#7"].pr, 7);
});

test("two copies of the chats keep the records of both", () => {
  const a = { "o/r#7": { url: "u7", at: 10, repo: "o/r", pr: 7 } };
  const b = { "o/x#3": { url: "u3", at: 20, repo: "o/x", pr: 3 } };
  const together = chat.mergeChats(a, b);
  assert.equal(Object.keys(together).sort().join(" "), "o/r#7 o/x#3");
  // For one chat in both, the newer one wins.
  const newer = { "o/r#7": { url: "new", at: 30, repo: "o/r", pr: 7 } };
  assert.equal(chat.mergeChats(a, newer)["o/r#7"].url, "new");
  assert.equal(chat.mergeChats(newer, a)["o/r#7"].url, "new");
});

test("a chat is forgotten when it is a week old, or its pull request is closed", () => {
  const now = Date.now();
  const chats = {
    "o/r#7": { url: "u7", at: now - 2 * 24 * 3600 * 1000, repo: "o/r", pr: 7 },
    "o/r#8": { url: "u8", at: now - 8 * 24 * 3600 * 1000, repo: "o/r", pr: 8 },
    "o/r#9": { url: "u9", at: now - 2 * 24 * 3600 * 1000, repo: "o/r", pr: 9 },
    "other/r#1": { url: "u1", at: now - 8 * 24 * 3600 * 1000, repo: "other/r", pr: 1 },
  };
  const kept = chat.pruneChats(chats, { now, repo: "o/r", openPrs: [7, 9] });
  assert.equal(Object.keys(kept).join(" "), ["o/r#7", "o/r#9"].join(" "));
  // Asked and there are none: the pull requests are closed, and their chats are forgotten.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "o/r", openPrs: [] })).join(" "), "");
  // Not known: nothing is forgotten on a guess.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "o/r", openPrs: null })).join(" "), "o/r#7 o/r#9");
  // Known to be merged: forgotten as well.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "o/r", mergedPrs: [9] })).includes("o/r#9"), false);
});

test("an open pull request outside the last sixty keeps its chat", () => {
  const store = storage();
  const mod = panel([], { storage: store });
  mod.chats = { "o/r#9": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 9 } };
  // The list of the open pull requests was cut short: it says nothing about the rest.
  mod.hub.prs = { status: "ok", complete: false, data: [{ branch: "feature/x", number: 7 }] };
  mod.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["o/r#9"], "a pull request outside the list keeps its chat");
  // The list is whole: what is not in it is closed, and its chat is forgotten.
  mod.hub.prs = { status: "ok", complete: true, data: [{ branch: "feature/x", number: 7 }] };
  mod.writeChats();
  assert.equal(JSON.parse(store.getItem(chat.KEY))["o/r#9"], undefined);
});

test("the next review of a pull request continues its chat", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx } = events();
  await mod.askChatGPT(cx);
  assert.equal(calls[0][1].join(" "), ["--session", browser.sessionName("/w"), "open", "https://chatgpt.com/c/abc-12345", "--new-tab"].join(" "));
  assert.ok(calls[1][1].includes("chatgpt/send"));
  assert.ok(calls[1][1].includes("--conversation"));
  assert.ok(calls[1][1].includes("abc-12345"));
  assert.equal(calls.length, 2);
});

test("a pull request without a chat gets a new one, and it is remembered", async () => {
  const calls = [];
  const mod = panel(calls);
  const { cx } = events();
  await mod.askChatGPT(cx);
  assert.equal(calls[0][1].join(" "), ["--session", browser.sessionName("/w"), "open", "https://chatgpt.com/", "--new-tab"].join(" "));
  assert.ok(calls[1][1].includes("--new"));
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
  assert.equal(JSON.parse(mod.store.getItem(chat.KEY))["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
});

test("the new chat button starts a new chat, even when one is saved", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx } = events();
  await mod.askChatGPT(cx, { fresh: true });
  assert.equal(calls[0][1].join(" "), ["--session", browser.sessionName("/w"), "open", "https://chatgpt.com/", "--new-tab"].join(" "));
  assert.ok(calls[1][1].includes("--new"));
  assert.ok(!calls[1][1].includes("--conversation"));
  // The old link is forgotten, the new one is remembered.
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
});

test("the review is saved under the pull request it was made for", async () => {
  const calls = [];
  // The branch is changed while the browser works: the chat belongs to the pull request
  // the review was made for.
  const mod = panel(calls, { onCall: (m) => { m.status.branch = "other"; m.heads = [{ name: "other", sha: "def" }]; } });
  const { cx } = events();
  await mod.askChatGPT(cx);
  assert.ok(mod.chats["o/r#7"]);
  assert.equal(mod.chats["o/r@other"], undefined);
});

test("a stored link that is not a conversation is not opened", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://evil.example/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx } = events();
  await mod.askChatGPT(cx);
  assert.ok(!calls[0][1].includes("evil.example"));
  assert.ok(calls[0][1].includes("https://chatgpt.com/"));
});

test("two copies of the panel do not lose each other's chats", async () => {
  const store = storage();
  const one = panel([], { storage: store, repo: "o/r", pr: 7 });
  const two = panel([], { storage: store, repo: "o/x", pr: 3 });
  const { cx } = events();
  await one.askChatGPT(cx);
  // The second copy knows nothing of the first one: it reads what is stored.
  two.chats = chat.readChats(store);
  await two.askChatGPT(cx);
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.ok(kept["o/r#7"]);
  assert.ok(kept["o/x#3"]);
});

test("a chat that was cleared in one copy does not come back in the other", () => {
  const store = storage();
  const saved = { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } };
  const one = panel([], { storage: store, chats: saved });
  const two = panel([], { storage: store, chats: saved });
  // The first copy forgets the chat.
  one.clearChat("o/r#7");
  assert.equal(one.chats["o/r#7"], undefined);
  // The second copy still has it, and writes what it has.
  two.writeChats();
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.equal(kept["o/r#7"], undefined, "a cleared chat stays cleared");
});

test("a chat that is made again after it was cleared is kept", () => {
  const store = storage();
  const mod = panel([], { storage: store, chats: { "o/r#7": { url: "u", at: 10, repo: "o/r", pr: 7 } } });
  mod.clearChat("o/r#7");
  // The new chat is newer than the deletion, even in the same millisecond.
  mod.saveChat({ key: "o/r#7", repo: "o/r", pr: 7 }, "new");
  assert.ok(JSON.parse(store.getItem(chat.KEY))["o/r#7"], "the new chat is a new one");
});

test("the chat of a branch that is only on the remote is kept", () => {
  const store = storage();
  const mod = panel([], { storage: store });
  mod.chats = { "o/r@feature/x": { url: "u", at: Date.now(), repo: "o/r", branch: "feature/x" } };
  // The local branch is gone, but the remote branch is still there.
  mod.heads = [];
  mod.remotes = [{ name: "origin/feature/x", remote: "origin", branch: "feature/x" }];
  mod.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["o/r@feature/x"], "the chat of a remote branch is not forgotten");
});
