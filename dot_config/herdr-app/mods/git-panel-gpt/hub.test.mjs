// What is sent to ChatGPT must be a link to the pull request: a branch name opens nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const hubURL = new URL("./hub.js", import.meta.url);
const { prLink, mergedOf } = functionsFrom(hubURL, {}, ["prLink", "mergedOf"]);
const hub = { prLink, mergedOf };
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {}, ["chatKey", "conversationId", "pruneChats", "WEEK"]);

test("the link is the pull request's own page", () => {
  assert.equal(prLink({ url: "https://github.com/o/r/pull/7" }, null, "feature/x"), "https://github.com/o/r/pull/7");
});

test("without a pull request, the link is where it would be made", () => {
  assert.equal(prLink(null, { url: "https://github.com/o/r", defaultBranch: "main" }, "feature/x"),
    "https://github.com/o/r/compare/main...feature/x");
  assert.equal(prLink(null, { url: "https://github.com/o/r", defaultBranch: null }, "x"),
    "https://github.com/o/r/compare/main...x");
});

test("with neither a link nor a branch, the number is said", () => {
  assert.equal(prLink({ number: 7 }, null, null), "#7");
  assert.equal(prLink(null, null, "feature/x"), "branch feature/x");
});

test("the prompt carries the pull request's link, not its branch name", () => {
  const panel = view(main, { hub, settings: () => ({ git_panel: { chatgpt_prompt: "review {pr} of {branch}" } }) });
  Object.assign(panel, {
    root: "/work", heads: [{ name: "feature/x", sha: "abc" }], status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" },
      prs: [{ branch: "feature/x", number: 7, url: "https://github.com/o/r/pull/7" }] },
  });
  assert.equal(panel.chatgptPrompt(), "review https://github.com/o/r/pull/7 of feature/x");
});

test("without a pull request, the prompt carries the compare link", () => {
  const panel = view(main, { hub, settings: () => ({ git_panel: { chatgpt_prompt: "review {pr} of {branch}" } }) });
  Object.assign(panel, {
    root: "/work", heads: [{ name: "feature/x", sha: "abc" }], status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" }, prs: [] },
  });
  assert.equal(panel.chatgptPrompt(), "review https://github.com/o/r/compare/main...feature/x of feature/x");
});

test("each worktree reviews in a browser session of its own, in a new tab", async () => {
  const calls = [];
  const panel = view(main, {
    hub, chat, settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    exec: async (cmd, args) => { calls.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; },
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  Object.assign(panel, {
    root: "/home/max/.herdr/worktrees/chezmoi/2", heads: [{ name: "feature/x", sha: "abc" }],
    status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" }, prs: [] },
  });
  await panel.askChatGPT({ notify() {}, sleep: async () => {} });
  for (const [cmd, args] of calls) {
    assert.equal(cmd, "chrome-use");
    assert.equal(args.slice(0, 2).join(" "), "--session git-panel-chezmoi-2");
  }
  assert.ok(calls[0][1].includes("--new-tab"));
  // The link of the chat that was made is read from the tab.
  assert.ok(calls.some(([, args]) => args.includes("get")));
});

test("the merged pull requests are read, and a branch knows its own", async () => {
  const exec = async (cmd, args) => {
    const merged = args[0] === "pr" && args.includes("merged");
    const stdout = merged
      ? JSON.stringify([{ number: 12, title: "Add the thing", url: "https://github.com/o/r/pull/12", headRefName: "feature/x", mergedAt: "2026-12-01T10:00:00Z" }])
      : "[]";
    return { code: 0, stdout, stderr: "" };
  };
  const { read, mergedOf } = functionsFrom(hubURL, { exec }, ["read", "mergedOf"]);
  const data = await read("/repo", null);
  assert.equal(data.merged.length, 1);
  assert.equal(data.merged[0].branch, "feature/x");
  assert.equal(data.merged[0].url, "https://github.com/o/r/pull/12");
  assert.equal(mergedOf(data.merged, "feature/x").number, 12);
  assert.equal(mergedOf(data.merged, "other"), null);
});

test("the panel knows the merged pull request of the branch it shows", () => {
  const panel = view(main, { hub, chat, settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }) });
  Object.assign(panel, {
    root: "/work", heads: [{ name: "feature/x", sha: "abc" }], status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" }, prs: [],
      merged: [{ branch: "feature/x", number: 12, title: "Add the thing", url: "https://github.com/o/r/pull/12" }] },
  });
  assert.equal(panel.mergedOf(panel.current()).number, 12);
  assert.equal(panel.mergedOf({ name: "other" }), null);
});
