// The chat of a pull request is remembered, reused for the next review of that pull
// request, and forgotten when it is a week old or the pull request is closed.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {},
  ["chatKey", "chatOf", "chatOfKey", "repoId", "readChats", "mergeChats", "pruneChats", "readGone", "mergeGone", "applyGone", "WEEK", "KEY", "GONE_KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabId", "tabLabel", "tabLabelled"]);
const hub = functionsFrom(new URL("./hub.js", import.meta.url), {}, ["prLink", "mergedOf"]);
// The links of the panel: the way a link is opened.
const linksOf = (exec) => functionsFrom(new URL("./links.js", import.meta.url), { exec }, ["openLink"]);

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
  const repo = o.repo ?? "o/r", number = o.pr ?? 7, branch = o.branch ?? "feature/x";
  const host = o.host ?? "github.com";
  // The tab of this pull request: it is there when the pull request has a chat, and it
  // shows that chat.
  const key = `${host}/${repo}#${number}`;
  const label = browser.tabLabel(key);
  const saved = (o.chats ?? {})[key];
  const tabs = saved ? [{ tabId: "t2", label, url: saved.url }] : [];
  const exec = async (cmd, args) => {
    calls.push([cmd, args]);
    if (o.onCall) await o.onCall(state.mod, cmd, args);
    // A tab of its own is opened for a pull request without a chat.
    if (args.includes("tab") && args.includes("new")) return { code: 0, stdout: JSON.stringify({ data: { tabId: "t9", label } }), stderr: "" };
    if (args.includes("list")) return { code: 0, stdout: JSON.stringify({ data: { tabs } }), stderr: "" };
    // The composer of the page is read with eval: chrome-use prints the answer of the
    // expression as JSON, and an empty composer is an empty string.
    if (args.includes("eval")) return { code: 0, stdout: '{"ok":true,"text":""}', stderr: "" };
    if (args.includes("url") || args[args.length - 2] === "url") return { code: 0, stdout: "✓ https://chatgpt.com/c/" + CONV, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = view(main, {
    hub: o.hub ?? hub, chat, browser, links: linksOf(exec), localStorage: store,
    settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    appHome: () => "/home/u/.config/herdr-app",
    readTextFile: async () => o.settingsFile ?? "{}",
    exec,
  });
  state.mod = mod;
  Object.assign(mod, {
    root: "/w", heads: [{ name: branch, sha: "abc" }], status: { branch }, remotes: [],
    hub: { repo: { name: repo, url: `https://${host}/${repo}`, defaultBranch: "main" },
      prs: { status: "ok", complete: true, data: [{ branch, number, url: `https://${host}/${repo}/pull/${number}` }] } },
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
  // Two servers may have the same owner/repo: the host is part of the name.
  assert.equal(chat.repoId({ name: "o/r", url: "https://github.com/o/r" }), "github.com/o/r");
  assert.equal(chat.repoId({ name: "o/r", url: "https://git.example.com/o/r" }), "git.example.com/o/r");
  assert.notEqual(chat.repoId({ name: "o/r", url: "https://github.com/o/r" }),
    chat.repoId({ name: "o/r", url: "https://git.example.com/o/r" }), "two hosts are two repositories");
  assert.equal(chat.repoId({ name: "o/r" }), "o/r", "an address that cannot be read is not invented");
});

test("what is stored is only believed when it is what it should be", () => {
  const store = storage();
  // A damaged store is no chats at all.
  store.setItem(chat.KEY, "{not json");
  assert.equal(Object.keys(chat.readChats(store)).length, 0);
  store.setItem(chat.KEY, "[1,2,3]");
  assert.equal(Object.keys(chat.readChats(store)).length, 0);
  store.setItem(chat.KEY, JSON.stringify({ "github.com/o/r#7": { url: "u", at: 5, repo: "github.com/o/r", pr: 7 }, "github.com/o/r#8": 5 }));
  const kept = chat.readChats(store);
  assert.equal(Object.keys(kept).join(" "), "github.com/o/r#7");
  assert.equal(kept["github.com/o/r#7"].pr, 7);
});

test("two copies of the chats keep the records of both", () => {
  const a = { "github.com/o/r#7": { url: "u7", at: 10, repo: "github.com/o/r", pr: 7 } };
  const b = { "github.com/o/x#3": { url: "u3", at: 20, repo: "github.com/o/x", pr: 3 } };
  const together = chat.mergeChats(a, b);
  assert.equal(Object.keys(together).sort().join(" "), "github.com/o/r#7 github.com/o/x#3");
  // For one chat in both, the newer one wins.
  const newer = { "github.com/o/r#7": { url: "new", at: 30, repo: "github.com/o/r", pr: 7 } };
  assert.equal(chat.mergeChats(a, newer)["github.com/o/r#7"].url, "new");
  assert.equal(chat.mergeChats(newer, a)["github.com/o/r#7"].url, "new");
});

test("a chat is forgotten when it is a week old, or its pull request is closed", () => {
  const now = Date.now();
  const chats = {
    "github.com/o/r#7": { url: "u7", at: now - 2 * 24 * 3600 * 1000, repo: "github.com/o/r", pr: 7 },
    "github.com/o/r#8": { url: "u8", at: now - 8 * 24 * 3600 * 1000, repo: "github.com/o/r", pr: 8 },
    "github.com/o/r#9": { url: "u9", at: now - 2 * 24 * 3600 * 1000, repo: "github.com/o/r", pr: 9 },
    "github.com/other/r#1": { url: "u1", at: now - 8 * 24 * 3600 * 1000, repo: "github.com/other/r", pr: 1 },
  };
  const kept = chat.pruneChats(chats, { now, repo: "github.com/o/r", openPrs: [7, 9] });
  assert.equal(Object.keys(kept).join(" "), ["github.com/o/r#7", "github.com/o/r#9"].join(" "));
  // Asked and there are none: the pull requests are closed, and their chats are forgotten.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "github.com/o/r", openPrs: [] })).join(" "), "");
  // Not known: nothing is forgotten on a guess.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "github.com/o/r", openPrs: null })).join(" "), "github.com/o/r#7 github.com/o/r#9");
  // Known to be merged: forgotten as well.
  assert.equal(Object.keys(chat.pruneChats(chats, { now, repo: "github.com/o/r", mergedPrs: [9] })).includes("github.com/o/r#9"), false);
});

test("a store of deletions that is not a store says nothing", () => {
  const store = storage();
  store.setItem(chat.GONE_KEY, "[1,2,3]");
  assert.equal(Object.keys(chat.readGone(store)).length, 0, "an array is not a store of deletions");
  store.setItem(chat.GONE_KEY, "{not json");
  assert.equal(Object.keys(chat.readGone(store)).length, 0);
  store.setItem(chat.GONE_KEY, JSON.stringify({ "github.com/o/r#7": 10, "github.com/o/r#8": "soon" }));
  const gone = chat.readGone(store);
  assert.equal(gone["github.com/o/r#7"], 10);
  assert.equal(gone["github.com/o/r#8"], undefined, "a value that is not a time is nothing");
});

test("an open pull request outside the last sixty keeps its chat", () => {
  const store = storage();
  const mod = panel([], { storage: store });
  mod.chats = { "github.com/o/r#9": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "github.com/o/r", pr: 9 } };
  // The list of the open pull requests was cut short: it says nothing about the rest.
  mod.hub.prs = { status: "ok", complete: false, data: [{ branch: "feature/x", number: 7 }] };
  mod.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#9"], "a pull request outside the list keeps its chat");
  // The list is whole: what is not in it is closed, and its chat is forgotten.
  mod.hub.prs = { status: "ok", complete: true, data: [{ branch: "feature/x", number: 7 }] };
  mod.writeChats();
  assert.equal(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#9"], undefined);
});

test("the next review of a pull request continues its chat", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "github.com/o/r#7": { url: "https://chatgpt.com/c/" + CONV, at: Date.now(), repo: "github.com/o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  // The tab that holds the chat is used: a click is not a new tab.
  assert.ok(calls[0][1].includes("tab") && calls[0][1].includes("list"), "the tabs of the session are looked at");
  assert.ok(calls.some(([, args]) => args.includes("--tab") && args.includes("t2")), "the tab of the chat is taken");
  assert.ok(!calls.some(([, args]) => args.includes("--new-tab")), "no new tab");
  // The prompt is sent by hand: the composer of the page is filled, Enter sends it.
  assert.ok(calls.some(([, args]) => args.includes("fill")), "the prompt is written into the composer");
  assert.ok(calls.some(([, args]) => args.includes("press") && args.includes("Enter")), "the review is sent");
  assert.ok(!calls.some(([, args]) => args.includes("chatgpt/send")), "the adapter of somebody else is not used");
});

test("a pull request without a chat gets a new one, and it is remembered", async () => {
  const calls = [];
  const mod = panel(calls);
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  // A tab of its own for this pull request: not the tab of another one.
  assert.ok(calls.some(([, args]) => args.includes("tab") && args.includes("new") && args.includes("https://chatgpt.com/")), "a tab of its own is opened");
  assert.ok(calls.some(([, args]) => args.includes("press") && args.includes("Enter")), "a new chat is started");
  assert.equal(mod.chats["github.com/o/r#7"].url, "https://chatgpt.com/c/" + CONV);
  assert.equal(JSON.parse(mod.store.getItem(chat.KEY))["github.com/o/r#7"].url, "https://chatgpt.com/c/" + CONV);
});

test("two pull requests get a tab of their own", async () => {
  const calls = [];
  const one = panel(calls, { pr: 7 });
  const two = panel(calls, { pr: 8 });
  const { cx, settle } = events();
  one.askChatGPT(cx);
  await settle();
  two.askChatGPT(cx);
  await settle();
  const labels = calls.filter(([, args]) => args.includes("tab") && args.includes("new")).map(([, args]) => args[args.indexOf("--label") + 1]);
  assert.equal(labels.length, 2, "each pull request opens a tab");
  assert.notEqual(labels[0], labels[1], "and the tabs are not the same tab");
  // The prompt goes into the tab of its own pull request.
  assert.ok(calls.some(([, args]) => args.includes("fill") && args.includes("--tab")), "the tab is named in the command");
});

test("the prompt is read from the app's settings", async () => {
  const calls = [];
  const mod = panel(calls, { settingsFile: JSON.stringify({ git_panel: { chatgpt_prompt: "from the file {pr}" } }) });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  const filled = calls.find(([, args]) => args.includes("fill"));
  assert.ok(filled, "the prompt is written into the composer");
  assert.ok(filled[1].join(" ").includes("from the file"), "the prompt of the settings file is used");
});

test("the prompt can be copied, to send it by hand", async () => {
  const calls = [];
  const mod = panel(calls);
  const copied = [];
  const { cx, settle } = events();
  cx.write_to_clipboard = (text) => copied.push(text);
  mod.copyPrompt(cx);
  await settle();
  assert.equal(copied.length, 1, "the prompt is in the clipboard");
  assert.ok(copied[0].includes("review"), "and it is the prompt of the pull request");
});

test("the new chat button starts a new chat, even when one is saved", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "github.com/o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "github.com/o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx, { fresh: true });
  await settle();
  assert.ok(calls.some(([, args]) => args.includes("open") && args.includes("https://chatgpt.com/") && !args.includes("--new-tab")));
  assert.ok(calls.some(([, args]) => args.includes("press") && args.includes("Enter")), "a new chat is started");
  assert.ok(!calls.some(([, args]) => args.some((a) => a.includes("/c/abc-12345"))), "the old chat is not continued");
  // The old link is forgotten, the new one is remembered.
  assert.equal(mod.chats["github.com/o/r#7"].url, "https://chatgpt.com/c/" + CONV);
});

test("the review is saved under the pull request it was made for", async () => {
  const calls = [];
  // The branch is changed while the browser works: the chat belongs to the pull request
  // the review was made for.
  const mod = panel(calls, { onCall: (m) => { m.status.branch = "other"; m.heads = [{ name: "other", sha: "def" }]; } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(mod.chats["github.com/o/r#7"]);
  assert.equal(mod.chats["o/r@other"], undefined);
});

test("a stored link that is not a conversation is not opened", async () => {
  const calls = [];
  const mod = panel(calls, { chats: { "github.com/o/r#7": { url: "https://evil.example/c/abc-12345", at: Date.now(), repo: "github.com/o/r", pr: 7 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(!calls.some(([, args]) => args.join(" ").includes("evil.example")));
  assert.ok(calls.some(([, args]) => args.includes("https://chatgpt.com/")));
});

test("a record that belongs to another pull request is not continued", async () => {
  const calls = [];
  // The record under the key of this pull request says it is another one.
  const mod = panel(calls, { chats: { "github.com/o/r#7": { url: "https://chatgpt.com/c/" + CONV, at: Date.now(), repo: "github.com/o/r", pr: 9 } } });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(!calls.some(([, args]) => args.some((a) => a.includes("/c/" + CONV))), "the chat of another pull request is not continued");
  assert.ok(calls.some(([, args]) => args.includes("press") && args.includes("Enter")), "a new chat is started");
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
  assert.ok(kept["github.com/o/r#7"]);
  assert.ok(kept["github.com/o/x#3"]);
});

test("a chat that was cleared in one copy does not come back in the other", () => {
  const store = storage();
  const saved = { "github.com/o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "github.com/o/r", pr: 7 } };
  const one = panel([], { storage: store, chats: saved });
  const two = panel([], { storage: store, chats: saved });
  // The first copy forgets the chat.
  one.clearChat("github.com/o/r#7");
  assert.equal(one.chats["github.com/o/r#7"], undefined);
  // The second copy still has it, and writes what it has.
  two.writeChats();
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.equal(kept["github.com/o/r#7"], undefined, "a cleared chat stays cleared");
});

test("a chat that is made again after it was cleared is kept", () => {
  const store = storage();
  const mod = panel([], { storage: store, chats: { "github.com/o/r#7": { url: "u", at: 10, repo: "github.com/o/r", pr: 7 } } });
  mod.clearChat("github.com/o/r#7");
  // The new chat is newer than the deletion, even in the same millisecond.
  mod.saveChat({ key: "github.com/o/r#7", repo: "github.com/o/r", pr: 7 }, "new");
  assert.ok(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#7"], "the new chat is a new one");
});

test("two copies that save the same chat keep the newer one", () => {
  const store = storage();
  const one = panel([], { storage: store });
  const two = panel([], { storage: store });
  one.saveChat({ key: "github.com/o/r#7", repo: "github.com/o/r", pr: 7 }, "first");
  two.saveChat({ key: "github.com/o/r#7", repo: "github.com/o/r", pr: 7 }, "second");
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.ok(kept["github.com/o/r#7"], "the chat is there");
  // The newer record wins, whichever copy wrote last.
  const newer = Math.max(one.chats["github.com/o/r#7"].at, two.chats["github.com/o/r#7"].at);
  one.writeChats();
  two.writeChats();
  assert.equal(one.chats["github.com/o/r#7"].at, newer);
  assert.equal(two.chats["github.com/o/r#7"].at, newer);
  assert.equal(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#7"].at, newer, "and it is what is stored");
});

test("a chat that is cleared in one copy and made again in the other is a new one", () => {
  const store = storage();
  const one = panel([], { storage: store, chats: { "github.com/o/r#7": { url: "u", at: 10, repo: "github.com/o/r", pr: 7 } } });
  const two = panel([], { storage: store, chats: { "github.com/o/r#7": { url: "u", at: 10, repo: "github.com/o/r", pr: 7 } } });
  one.clearChat("github.com/o/r#7");
  // The other copy makes a new chat: it is newer than the deletion.
  two.saveChat({ key: "github.com/o/r#7", repo: "github.com/o/r", pr: 7 }, "new");
  two.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#7"], "the new chat is a new one");
  // And the copy that cleared it does not bring the old one back.
  one.writeChats();
  const kept = JSON.parse(store.getItem(chat.KEY));
  assert.equal(kept["github.com/o/r#7"].url, "new", "the old chat does not come back");
});

test("two copies that clear the same chat both forget it", () => {
  const store = storage();
  const saved = { "github.com/o/r#7": { url: "u", at: 10, repo: "github.com/o/r", pr: 7 } };
  const one = panel([], { storage: store, chats: saved });
  const two = panel([], { storage: store, chats: saved });
  one.clearChat("github.com/o/r#7");
  two.clearChat("github.com/o/r#7");
  assert.equal(JSON.parse(store.getItem(chat.KEY))["github.com/o/r#7"], undefined);
  assert.ok(JSON.parse(store.getItem(chat.GONE_KEY))["github.com/o/r#7"], "the deletion is kept");
});

test("the chat of a branch that is only on the remote is kept", () => {
  const store = storage();
  const mod = panel([], { storage: store });
  mod.chats = { "o/r@feature/x": { url: "u", at: Date.now(), repo: "github.com/o/r", branch: "feature/x" } };
  // The local branch is gone, but the remote branch is still there.
  mod.heads = [];
  mod.remotes = [{ name: "origin/feature/x", remote: "origin", branch: "feature/x" }];
  mod.writeChats();
  assert.ok(JSON.parse(store.getItem(chat.KEY))["o/r@feature/x"], "the chat of a remote branch is not forgotten");
});
