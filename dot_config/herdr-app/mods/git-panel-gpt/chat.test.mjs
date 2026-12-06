// The chat of a pull request is remembered, reused for the next review of that pull
// request, and forgotten when it is a week old or the pull request is closed.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {},
  ["chatKey", "chatOf", "chatOfKey", "readChats", "mergeChats", "pruneChats", "readGone", "mergeGone", "applyGone", "WEEK", "KEY", "GONE_KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabFor"]);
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
const CONV = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
function panel(calls, o = {}) {
  const state = {};
  const store = o.storage ?? storage();
  const mod = view(main, {
    hub: o.hub ?? hub, chat, browser, localStorage: store,
    settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      if (o.onCall) await o.onCall(state.mod, cmd, args);
      if (args.includes("list")) return { code: 0, stdout: `  [t2] [created] ChatGPT - https://chatgpt.com/c/${CONV}\n`, stderr: "" };
      if (args.includes("url") || args[args.length - 2] === "url") return { code: 0, stdout: "✓ https://chatgpt.com/c/" + CONV, stderr: "" };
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

test("a store of deletions that is not a store says nothing", () => {
  const store = storage();
  store.setItem(chat.GONE_KEY, "[1,2,3]");
  assert.equal(Object.keys(chat.readGone(store)).length, 0, "an array is not a store of deletions");
  store.setItem(chat.GONE_KEY, "{not json");
  assert.equal(Object.keys(chat.readGone(store)).length, 0);
  store.setItem(chat.GONE_KEY, JSON.stringify({ "o/r#7": 10, "o/r#8": "soon" }));
  const gone = chat.readGone(store);
  assert.equal(gone["o/r#7"], 10);
  assert.equal(gone["o/r#8"], undefined, "a value that is not a time is nothing");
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
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://chatgpt.com/c/" + CONV, at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  // The tab that holds the chat is used: a click is not a new tab.
  assert.ok(calls[0][1].includes("tab") && calls[0][1].includes("list"), "the tabs of the session are looked at");
  assert.ok(calls.some(([, args]) => args.includes("select") && args.includes("t2")), "the tab of the chat is taken");
  assert.ok(!calls.some(([, args]) => args.includes("--new-tab")), "no new tab");
  const send = calls.find(([, args]) => args.includes("chatgpt/send"));
  assert.ok(send, "the review is sent");
  assert.ok(send[1].includes("--conversation"));
  assert.ok(send[1].includes(CONV));
});

test("a pull request without a chat gets a new one, and it is remembered", async () => {
  const calls = [];
  const mod = panel(calls);
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(calls.some(([, args]) => args.includes("open") && args.includes("https://chatgpt.com/") && !args.includes("--new-tab")), "the session's own tab is taken");
  assert.ok(calls.some(([, args]) => args.includes("--new")), "a new chat is started");
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/" + CONV);
  assert.equal(JSON.parse(mod.store.getItem(chat.KEY))["o/r#7"].url, "https://chatgpt.com/c/" + CONV);
});

test("the new chat button starts a new chat, even when one is saved", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx, { fresh: true });
  await settle();
  assert.ok(calls.some(([, args]) => args.includes("open") && args.includes("https://chatgpt.com/") && !args.includes("--new-tab")));
  const send = calls.find(([, args]) => args.includes("chatgpt/send"));
  assert.ok(send[1].includes("--new"));
  assert.ok(!send[1].includes("--conversation"));
  // The old link is forgotten, the new one is remembered.
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/" + CONV);
});

test("the review is saved under the pull request it was made for", async () => {
  const calls = [];
  // The branch is changed while the browser works: the chat belongs to the pull request
  // the review was made for.
  const mod = panel(calls, { onCall: (m) => { m.status.branch = "other"; m.heads = [{ name: "other", sha: "def" }]; } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(mod.chats["o/r#7"]);
  assert.equal(mod.chats["o/r@other"], undefined);
});

test("a stored link that is not a conversation is not opened", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://evil.example/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(!calls.some(([, args]) => args.join(" ").includes("evil.example")));
  assert.ok(calls.some(([, args]) => args.includes("https://chatgpt.com/")));
});

test("a record that belongs to another pull request is not continued", async () => {
  const calls = [];
  // The record under the key of this pull request says it is another one.
  const mod = panel(calls, { chats: { "o/r#7": { url: "https://chatgpt.com/c/" + CONV, at: Date.now(), repo: "o/r", pr: 9 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(!calls.some(([, args]) => args.includes("--conversation")), "the chat of another pull request is not continued");
  assert.ok(calls.some(([, args]) => args.includes("--new")), "a new chat is started");
});

test("two copies of the panel do not lose each other's chats", async () => {
  const store = storage();
  const one = panel([], { storage: store, repo: "o/r", pr: 7 });
  const two = panel([], { storage: store, repo: "o/x", pr: 3 });
  const { cx, settle } = events();
  one.askChatGPT(cx);
  await settle();
  // The second copy knows nothing of the first one: it reads what is stored.
  two.chats = chat.readChats(store);
  two.askChatGPT(cx);
  await settle();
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

test("two copies that save the same chat keep the newer one", () => {
  const store = storage();
  const one = panel([], { storage: store });
  const two = panel([], { storage: store });
  one.saveChat({ key: "o/r#7", repo: "o/r", pr: 7 }, "first");
  two.saveChat({ key: "o/r#7", repo: "o/r", pr: 7 }, "second");
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.ok(kept["o/r#7"], "the chat is there");
  // The newer record wins, whichever copy wrote last.
  const newer = Math.max(one.chats["o/r#7"].at, two.chats["o/r#7"].at);
  one.writeChats();
  two.writeChats();
  assert.equal(one.chats["o/r#7"].at, newer);
  assert.equal(two.chats["o/r#7"].at, newer);
  assert.equal(JSON.parse(store.getItem(chat.KEY))["o/r#7"].at, newer, "and it is what is stored");
});

test("a chat that is cleared in one copy and made again in the other is a new one", () => {
  const store = storage();
  const one = panel([], { storage: store, chats: { "o/r#7": { url: "u", at: 10, repo: "o/r", pr: 7 } } });
  const two = panel([], { storage: store, chats: { "o/r#7": { url: "u", at: 10, repo: "o/r", pr: 7 } } });
  one.clearChat("o/r#7");
  // The other copy makes a new chat: it is newer than the deletion.
  two.saveChat({ key: "o/r#7", repo: "o/r", pr: 7 }, "new");
  two.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["o/r#7"], "the new chat is a new one");
  // And the copy that cleared it does not bring the old one back.
  one.writeChats();
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.equal(kept["o/r#7"].url, "new", "the old chat does not come back");
});

test("two copies that clear the same chat both forget it", () => {
  const store = storage();
  const saved = { "o/r#7": { url: "u", at: 10, repo: "o/r", pr: 7 } };
  const one = panel([], { storage: store, chats: saved });
  const two = panel([], { storage: store, chats: saved });
  one.clearChat("o/r#7");
  two.clearChat("o/r#7");
  assert.equal(JSON.parse(store.getItem(chat.KEY))["o/r#7"], undefined);
  assert.ok(JSON.parse(store.getItem(chat.GONE_KEY))["o/r#7"], "the deletion is kept");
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
