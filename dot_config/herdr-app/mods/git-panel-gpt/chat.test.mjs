// The chat of a pull request is remembered, reused for the next review of that pull
// request, and forgotten when it is a week old or the pull request is closed.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {}, ["chatKey", "conversationId", "pruneChats", "WEEK"]);
const hub = functionsFrom(new URL("./hub.js", import.meta.url), {}, ["prLink"]);

const store = {};
const localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };

// A panel on one pull request, with the calls it makes to the browser recorded.
function panel(calls, chats = {}) {
  const mod = view(main, {
    hub, chat, localStorage,
    settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    exec: async (cmd, args) => {
      calls.push([cmd, args]);
      if (args[args.length - 2] === "url" || args.includes("url")) return { code: 0, stdout: "✓ https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  Object.assign(mod, {
    root: "/w", heads: [{ name: "feature/x", sha: "abc" }], status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" },
      prs: [{ branch: "feature/x", number: 7, url: "https://github.com/o/r/pull/7" }] },
    chats,
  });
  return mod;
}

test("a chat belongs to a pull request, or to a branch when there is none", () => {
  assert.equal(chat.chatKey("o/r", { number: 7 }, "feature/x"), "o/r#7");
  assert.equal(chat.chatKey("o/r", null, "feature/x"), "o/r@feature/x");
  assert.equal(chat.chatKey(null, { number: 7 }, "feature/x"), null);
});

test("the id of a conversation is read from its link", () => {
  assert.equal(chat.conversationId("✓ https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d"), "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
  assert.equal(chat.conversationId("https://chatgpt.com/"), null);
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
});

test("the next review of a pull request continues its chat", async () => {
  const calls = [];
  const mod = panel(calls, { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } });
  const { cx } = events();
  await mod.askChatGPT(cx);
  assert.equal(calls[0][1].join(" "), ["--session", "git-panel-w", "open", "https://chatgpt.com/c/abc-12345", "--new-tab"].join(" "));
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
  assert.equal(calls[0][1].join(" "), ["--session", "git-panel-w", "open", "https://chatgpt.com/", "--new-tab"].join(" "));
  assert.ok(calls[1][1].includes("--new"));
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
  assert.equal(JSON.parse(localStorage.getItem("chats"))["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
});

test("the new chat button starts a new chat, even when one is saved", async () => {
  const calls = [];
  const mod = panel(calls, { "o/r#7": { url: "https://chatgpt.com/c/abc-12345", at: Date.now(), repo: "o/r", pr: 7 } });
  const { cx } = events();
  await mod.askChatGPT(cx, { fresh: true });
  assert.equal(calls[0][1].join(" "), ["--session", "git-panel-w", "open", "https://chatgpt.com/", "--new-tab"].join(" "));
  assert.ok(calls[1][1].includes("--new"));
  assert.ok(!calls[1][1].includes("--conversation"));
  // The old link is forgotten, the new one is remembered.
  assert.equal(mod.chats["o/r#7"].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
});
