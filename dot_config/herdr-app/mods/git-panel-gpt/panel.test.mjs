// The state of the panel: what it says about GitHub, and what it keeps of an
// answer that came back too late.
import test from "node:test";
import assert from "node:assert/strict";
import { view, functionsFrom, events } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);
const chat = functionsFrom(new URL("./chat.js", import.meta.url), {}, ["chatKey", "chatOf", "chatOfKey", "repoId", "readChats", "mergeChats", "pruneChats", "readGone", "mergeGone", "applyGone", "WEEK", "KEY", "GONE_KEY"]);
const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabId", "tabLabel", "tabLabelled"]);
const hubApi = functionsFrom(new URL("./hub.js", import.meta.url), {}, ["prLink"]);
// The links of the panel: the way a link is opened.
const linksOf = (exec) => functionsFrom(new URL("./links.js", import.meta.url), { exec }, ["openLink"]);

// The pull request the tests are about, and the tab of its own in the browser.
const PR = "github.com/o/r#7";
const LABEL = browser.tabLabel(PR);
const CONVERSATION = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
// The tabs of the session, as the browser lists them.
const tabs = (url) => JSON.stringify({ data: { tabs: [{ tabId: "t2", label: LABEL, url }] } });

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
  const exec = o.exec ?? (async () => ({ code: 0, stdout: "", stderr: "" }));
  const mod = view(main, {
    hub: { ...hubApi, ...(o.hub ?? {}) }, chat, browser, links: linksOf(exec), localStorage: storage(),
    settings: () => ({}), exec,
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

test("the review of one pull request goes on in one tab", async () => {
  const calls = [];
  const conversation = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("list")) return { code: 0, stdout: tabs(`https://chatgpt.com/c/${conversation}`), stderr: "" };
    // The composer is read with eval: chrome-use prints the answer as JSON, and an
    // empty composer is an empty string.
    if (args.includes("eval")) return { code: 0, stdout: '{"ok":true,"text":""}', stderr: "" };
    // The address of the tab that is active.
    if (args.includes("get")) return { code: 0, stdout: `https://chatgpt.com/c/${conversation}`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  mod.hub = { repo: { name: "o/r", url: "https://github.com/o/r" }, prs: { data: [{ branch: "feature/x", number: 7, oid: "abc" }] } };
  mod.chats = { "github.com/o/r#7": { url: `https://chatgpt.com/c/${conversation}`, at: Date.now(), repo: "github.com/o/r", pr: 7 } };
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  // The same pull request, the same chat, the same tab: a click is not a new tab.
  assert.ok(!calls.some((c) => c.includes("tab new")), "no new tab");
  assert.ok(calls.some((c) => c.includes("--tab t2 get url")), "the tab that holds the chat is used");
  assert.ok(!calls.some((c) => c.includes("open ")), "the tab that holds the chat is not opened again");
  // The prompt is sent by hand: the composer of the page is filled and Enter sends it.
  assert.ok(calls.some((c) => c.includes("wait div[role=")), "the page is waited for");
  assert.ok(calls.some((c) => c.includes("fill div[role=")), "the prompt is written into the composer");
  assert.ok(calls.some((c) => c.includes("press Enter --selector div[role=")), "Enter sends it");
  assert.ok(!calls.some((c) => c.includes("chatgpt/send")), "the adapter of somebody else is not used");
  assert.equal(mod.busy, null, "the button is free again");
});

test("a chat that does not load is said so, and nothing is sent", async () => {
  const calls = [];
  const conversation = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("list")) return { code: 0, stdout: tabs(`https://chatgpt.com/c/${conversation}`), stderr: "" };
    // The page of the chat does not load: there is no composer to write into.
    if (args.includes("wait")) return { code: 1, stdout: "", stderr: "Wait timed out after 25000ms" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  mod.hub = { repo: { name: "o/r", url: "https://github.com/o/r" }, prs: { data: [{ branch: "feature/x", number: 7, oid: "abc" }] } };
  mod.chats = { "github.com/o/r#7": { url: `https://chatgpt.com/c/${conversation}`, at: Date.now(), repo: "github.com/o/r", pr: 7 } };
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.match(mod.note?.error ?? "", /composer/, "the person is told that there is nowhere to write");
  assert.ok(!calls.some((c) => c.includes("press Enter")), "nothing was sent");
  assert.equal(mod.busy, null, "the button is free again");
});

test("a composer that cannot be read is not a send that worked", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("list")) return { code: 0, stdout: tabs(`https://chatgpt.com/c/${CONVERSATION}`), stderr: "" };
    // The composer cannot be read: a failed check says nothing about the send.
    if (args.includes("eval")) return { code: 1, stdout: "", stderr: "eval failed" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  mod.hub = { repo: { name: "o/r", url: "https://github.com/o/r" }, prs: { data: [{ branch: "feature/x", number: 7, oid: "abc" }] } };
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.match(mod.note?.error ?? "", /could not be read/, "the person is told that the send is not known");
  assert.equal(calls.filter((c) => c.includes("press Enter")).length, 1, "the prompt is not sent a second time");
});

test("a composer that still holds the prompt is not a send that worked", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("list")) return { code: 0, stdout: tabs(`https://chatgpt.com/c/${CONVERSATION}`), stderr: "" };
    // The prompt is still in the box: ChatGPT did not send it.
    if (args.includes("eval")) return { code: 0, stdout: '{"ok":true,"text":"the prompt"}', stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  mod.hub = { repo: { name: "o/r", url: "https://github.com/o/r" }, prs: { data: [{ branch: "feature/x", number: 7, oid: "abc" }] } };
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.match(mod.note?.error ?? "", /stayed in the composer/, "the person is told that the prompt is still there");
  assert.equal(calls.filter((c) => c.includes("press Enter")).length, 1, "the prompt is not sent a second time");
});

test("a pull request outside of the cut-off list is asked for by name", async () => {
  const asked = [];
  const mod = panel({
    hub: {
      repo: async () => ({ name: "o/r", url: "https://github.com/o/r" }),
      read: async () => ({
        prs: { status: "ok", data: [], complete: false },
        merged: { status: "ok", data: [] },
        runs: { status: "ok", data: {} },
        releases: { status: "ok", data: [] }, running: false,
      }),
      prsOfBranch: async (_root, _on, branch) => {
        asked.push(branch);
        return { status: "ok", data: [{ branch, number: 42, oid: "abc", title: "The one" }], error: "" };
      },
    },
  });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  const { cx, settle } = events();
  mod.readHub(cx);
  await settle();
  assert.deepEqual(asked, ["feature/x"], "the pull request of the branch is asked for");
  assert.equal(mod.hub.prs.data[0]?.number, 42, "the pull request of the branch is there");
});

test("a tab that shows another chat is not the chat of the pull request", async () => {
  const calls = [];
  const conversation = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
  const other = "11111111-2222-3333-4444-555555555555";
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("list")) return { code: 0, stdout: tabs(`https://chatgpt.com/c/${conversation}`), stderr: "" };
    if (args.includes("eval")) return { code: 0, stdout: '{"ok":true,"text":""}', stderr: "" };
    // The tab that was picked shows another chat.
    if (args.includes("get")) return { code: 0, stdout: `https://chatgpt.com/c/${other}`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  mod.heads = [{ name: "feature/x", sha: "abc" }];
  mod.status = { branch: "feature/x" };
  mod.hub = { repo: { name: "o/r", url: "https://github.com/o/r" }, prs: { data: [{ branch: "feature/x", number: 7, oid: "abc" }] } };
  mod.chats = { "github.com/o/r#7": { url: `https://chatgpt.com/c/${conversation}`, at: Date.now(), repo: "github.com/o/r", pr: 7 } };
  const { cx, settle } = events();
  mod.askChatGPT(cx);
  await settle();
  assert.ok(calls.some((c) => c.includes("open https://chatgpt.com/c/" + conversation)), "the address of the chat is opened again");
  // chrome-use's open always goes to the tab that is in front: the tab of this pull
  // request is put in front first, and no other tab is touched.
  assert.ok(calls.some((c) => c.includes("tab select t2")), "the tab of this pull request is put in front");
  assert.ok(!calls.some((c) => c.includes("tab new")), "and it is not a new tab");
});

test("a link of the panel is opened in the browser that is already running", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  const opened = [];
  const cx = { open_url: (u) => opened.push(u), notify() {}, spawn() {} };
  await mod.act({ op: "url", url: "https://github.com/o/r/pull/7" }, cx);
  // The app's own way to open a link leaves it closed when a browser is running.
  assert.deepEqual(calls, ["xdg-open https://github.com/o/r/pull/7"], "the browser of the system is asked");
  assert.deepEqual(opened, [], "the app's own way is not used");
});

test("a link is opened the app's way when the browser of the system is not there", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    return { code: 1, stdout: "", stderr: "xdg-open: not found" };
  };
  const mod = panel({ exec });
  const opened = [];
  const cx = { open_url: (u) => opened.push(u), notify() {}, spawn() {} };
  await mod.act({ op: "url", url: "https://github.com/o/r/pull/7" }, cx);
  assert.deepEqual(calls, ["xdg-open https://github.com/o/r/pull/7"], "the browser of the system is asked");
  assert.deepEqual(opened, ["https://github.com/o/r/pull/7"], "the app opens the link itself");
});

test("a link that is not a link is not opened", async () => {
  const calls = [];
  const exec = async (command, args) => {
    calls.push([command, ...args].join(" "));
    return { code: 0, stdout: "", stderr: "" };
  };
  const mod = panel({ exec });
  const opened = [];
  const cx = { open_url: (u) => opened.push(u), notify() {}, spawn() {} };
  await mod.act({ op: "url", url: "file:///etc/passwd" }, cx);
  assert.deepEqual(calls, [], "nothing is opened");
  assert.deepEqual(opened, [], "nothing is opened");
});
