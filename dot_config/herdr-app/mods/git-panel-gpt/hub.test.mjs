// What GitHub says about the repository: each part on its own, the merged pull request
// of a branch only when it can be proven, and a link to what is to be reviewed.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const hubURL = new URL("./hub.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {}, ["chatKey", "chatOfKey", "repoId", "readChats", "mergeChats", "pruneChats", "WEEK", "KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabId", "tabLabel", "tabLabelled"]);
// The links of the panel: the way a link is opened.
const linksOf = (exec) => functionsFrom(new URL("./links.js", import.meta.url), { exec }, ["openLink"]);

// gh, as the tests answer it: the merged pull request of "feature/x" is the one of "abc".
const MERGED = { number: 12, title: "Add the thing", url: "https://github.com/o/r/pull/12",
  headRefName: "feature/x", headRefOid: "abc", mergedAt: "2026-12-01T10:00:00Z" };
const ghCalls = [];
const exec = async (cmd, args) => {
  ghCalls.push([cmd, args]);
  if (args[0] === "pr" && args.includes("--head")) return { code: 0, stdout: JSON.stringify([MERGED]), stderr: "" };
  return { code: 0, stdout: "[]", stderr: "" };
};
const hub = functionsFrom(hubURL, { exec }, ["prLink", "mergedOf", "mergedOfBranch"]);

test("the link is the pull request's own page", () => {
  assert.equal(hub.prLink({ url: "https://github.com/o/r/pull/7" }, null, "feature/x"), "https://github.com/o/r/pull/7");
});

test("the comparison is a link only when the branch is on GitHub", () => {
  const repo = { url: "https://github.com/o/r", defaultBranch: "main" };
  assert.equal(hub.prLink(null, repo, "feature/x", true), "https://github.com/o/r/compare/main...feature/x");
  // A branch that is only local: there is no comparison to open.
  assert.equal(hub.prLink(null, repo, "feature/x", false), "branch feature/x (not published yet)");
  // GitHub gave no default branch: "main" is not the answer.
  assert.equal(hub.prLink(null, { url: repo.url, defaultBranch: null }, "feature/x", true),
    "branch feature/x (GitHub gave no default branch)");
});

test("with neither a link nor a branch, the number is said", () => {
  assert.equal(hub.prLink({ number: 7 }, null, null), "#7");
  assert.equal(hub.prLink(null, null, "feature/x"), "branch feature/x");
});

test("the repository of a run is read from its own address, also on Enterprise", () => {
  const runRepo = functionsFrom(hubURL, { exec, URL }, ["runRepo"]).runRepo;
  assert.equal(runRepo({ id: 42, url: "https://github.com/o/r/actions/runs/42" }, "https://github.com/o/r"),
    "github.com/o/r");
  // An Enterprise host of its own is read the same way as github.com.
  assert.equal(runRepo({ id: 42, url: "https://github.example.com/o/r/actions/runs/42" }, "https://github.example.com/o/r"),
    "github.example.com/o/r");
  // Another host, another run, and a link that is not a run: none of them is this one.
  assert.equal(runRepo({ id: 42, url: "https://github.com/o/r/actions/runs/42" }, "https://github.example.com/o/r"), null);
  assert.equal(runRepo({ id: 42, url: "https://github.com/o/r/actions/runs/43" }, "https://github.com/o/r"), null);
  assert.equal(runRepo({ id: 42, url: "https://github.com/o/r/actions/runs/42/attempts/1" }, "https://github.com/o/r"), null);
  assert.equal(runRepo({ id: 42, url: "https://evil.example/o/r/actions/runs/42" }, "https://github.com/o/r"), null);
  assert.equal(runRepo({ id: 42, url: "not a link" }, "https://github.com/o/r"), null);
});

test("the merged pull request of a branch is the one of the commit the branch is at", () => {
  const merged = [{ branch: "feature/x", oid: "abc", number: 12 }];
  assert.equal(hub.mergedOf(merged, "feature/x", "abc").number, 12);
  // The branch was deleted and made again: it is at another commit, and that is not its own.
  assert.equal(hub.mergedOf(merged, "feature/x", "def"), null);
  assert.equal(hub.mergedOf(merged, "feature/x", null), null);
  assert.equal(hub.mergedOf(merged, "other", "abc"), null);
});

test("a pull request with conflicts says so, and a clean one does not", () => {
  const prEntry = functionsFrom(hubURL, { exec }, ["prEntry"]).prEntry;
  assert.equal(prEntry({ number: 7, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }).conflict, true);
  assert.equal(prEntry({ number: 7, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }).conflict, false);
  // GitHub is still computing it: that is not a conflict.
  assert.equal(prEntry({ number: 7, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }).conflict, false);
});

test("the pull requests are asked for their merge state", async () => {
  const calls = [];
  const exec = async (cmd, args) => { calls.push(args); return { code: 0, stdout: "[]", stderr: "" }; };
  const hub = functionsFrom(hubURL, { exec }, ["read"]);
  await hub.read("/repo", null);
  const asked = calls.find(args => args[0] === "pr")?.join(",") ?? "";
  assert.ok(asked.includes("mergeable"), asked);
  assert.ok(asked.includes("mergeStateStatus"), asked);
});

test("the merged pull request of a branch is asked for that branch alone", async () => {
  ghCalls.length = 0;
  const list = await hub.mergedOfBranch("/repo", null, "feature/x");
  assert.equal(list.length, 1);
  assert.equal(list[0].oid, "abc");
  const args = ghCalls[ghCalls.length - 1][1];
  assert.ok(args.includes("--head"));
  assert.equal(args[args.indexOf("--head") + 1], "feature/x");
  assert.ok(args.includes("merged"));
});

test("a part that could not be read says so, and the other parts are still read", async () => {
  const exec = async (cmd, args) => {
    if (args[0] === "pr" && args.includes("merged")) return { code: 1, stdout: "", stderr: "no merged pull requests" };
    return { code: 0, stdout: "[]", stderr: "" };
  };
  const { read } = functionsFrom(hubURL, { exec }, ["read"]);
  const data = await read("/repo", null);
  assert.equal(data.merged.status, "error");
  assert.equal(data.prs.status, "ok");
  assert.equal(data.runs.status, "ok");
  assert.equal(data.releases.status, "ok");
  // An empty list is not the same as a failed request.
  assert.deepEqual(Object.keys(data.merged.data).join(" "), "");
});

// A panel on a branch, with what GitHub said about it.
function panel(o = {}) {
  const mod = view(main, { hub, chat, browser, links: linksOf(async () => ({ code: 0, stdout: "", stderr: "" })), settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }) });
  Object.assign(mod, {
    root: "/work", heads: [{ name: "feature/x", sha: o.sha ?? "abc" }], status: { branch: "feature/x" },
    remotes: o.remotes ?? [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" },
      prs: { status: "ok", complete: true, data: o.prs ?? [] } },
  });
  return mod;
}

test("the panel knows the merged pull request of the branch it shows", async () => {
  const mod = panel();
  await mod.readMerged({ notify() {} });
  assert.equal(mod.mergedOf(mod.current()).number, 12);
});

test("a branch that was made again with another commit has no badge", async () => {
  const mod = panel({ sha: "def" });
  await mod.readMerged({ notify() {} });
  assert.equal(mod.mergedOf(mod.current()), null);
});

test("the prompt carries the pull request's link, not its branch name", async () => {
  const mod = panel({ prs: [{ branch: "feature/x", number: 7, url: "https://github.com/o/r/pull/7" }] });
  assert.equal(await mod.chatgptPrompt(), "review https://github.com/o/r/pull/7");
});

test("without a pull request, the prompt carries the compare link", async () => {
  const mod = panel({ remotes: [{ name: "origin/feature/x", remote: "origin", branch: "feature/x", sha: "abc" }] });
  assert.equal(await mod.chatgptPrompt(), "review https://github.com/o/r/compare/main...feature/x");
});

test("a branch that is not on GitHub gets no comparison link", async () => {
  const mod = panel();
  assert.equal(await mod.chatgptPrompt(), "review branch feature/x (not published yet)");
});

test("each worktree reviews in a browser session of its own", async () => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, args]);
    // A tab of its own for the pull request, and the tabs of the session.
    if (args.includes("tab") && args.includes("new")) return { code: 0, stdout: JSON.stringify({ data: { tabId: "t9" } }), stderr: "" };
    if (args.includes("list")) return { code: 0, stdout: JSON.stringify({ data: { tabs: [] } }), stderr: "" };
    // The composer of the page is read with eval: chrome-use prints the answer as JSON.
    if (args.includes("eval")) return { code: 0, stdout: '{"ok":true,"text":""}', stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = view(main, {
    hub, chat, browser, links: linksOf(exec), settings: () => ({ git_panel: { chatgpt_prompt: "review {pr}" } }),
    exec,
    localStorage: { getItem: () => null, setItem: () => {} },
  });
  Object.assign(mod, {
    root: "/home/max/.herdr/worktrees/chezmoi/2", heads: [{ name: "feature/x", sha: "abc" }],
    status: { branch: "feature/x" }, remotes: [],
    hub: { repo: { name: "o/r", url: "https://github.com/o/r", defaultBranch: "main" },
      prs: { status: "ok", complete: true, data: [] } },
    chats: {}, gone: new Set(),
  });
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  for (const [cmd, args] of calls) {
    assert.equal(cmd, "chrome-use");
    assert.equal(args.slice(0, 2).join(" "), `--session ${browser.sessionName("/home/max/.herdr/worktrees/chezmoi/2")}`);
  }
  assert.ok(!calls.some(([, args]) => args.includes("--new-tab")), "a click does not open a new tab");
  assert.ok(calls.some(([, args]) => args.includes("tab") && args.includes("new")), "but the pull request gets a tab of its own");
  // The link of the chat that was made is read from the tab.
  assert.ok(calls.some(([, args]) => args.includes("get")));
});
