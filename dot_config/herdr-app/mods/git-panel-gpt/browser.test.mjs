// The browser session of a worktree, and the link of a ChatGPT conversation: what the
// panel opens is decided here, before anything is awaited.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabId", "tabLabel", "tabLabelled"]);

test("two worktrees that end the same get sessions of their own", () => {
  const a = browser.sessionName("/home/user/project-a/worktree");
  const b = browser.sessionName("/home/user/project-b/worktree");
  assert.notEqual(a, b);
  assert.ok(a.startsWith("git-panel-"));
  assert.ok(b.startsWith("git-panel-"));
});

test("the name of a session is short enough for a socket path", () => {
  // The name of a session becomes a socket path, and the path of a socket is
  // short: a long worktree name must not make the session impossible.
  const long = "/home/max/.herdr/worktrees/singularity_clone_kmp/refactor-tooling-simplify-the-affected-test-selectors-and-their-fixtures";
  const name = browser.sessionName(long);
  assert.ok(name.length <= 45, "the name is short: " + name);
  assert.ok(("/run/user/1000/chrome-use/" + name + ".sock").length < 101, "and the socket path of it fits");
});

test("the same worktree always gets the same session", () => {
  assert.equal(browser.sessionName("/home/user/project-a/worktree"), browser.sessionName("/home/user/project-a/worktree"));
  assert.equal(browser.sessionName("/home/user/project-a/worktree/"), browser.sessionName("/home/user/project-a/worktree"));
});

test("only a conversation of chatgpt.com is a conversation", () => {
  const id = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
  assert.equal(browser.conversationId(`https://chatgpt.com/c/${id}`), id);
  assert.equal(browser.conversationId(`✓ https://chatgpt.com/c/${id}`), id);
  // Another site, another scheme, another path, and too short an id: none of them is one.
  assert.equal(browser.conversationId(`https://evil.example/c/${id}`), null);
  assert.equal(browser.conversationId(`http://chatgpt.com/c/${id}`), null);
  assert.equal(browser.conversationId("https://chatgpt.com/share/abc"), null);
  assert.equal(browser.conversationId("https://chatgpt.com/c/short"), null);
  assert.equal(browser.conversationId("not a link"), null);
});

test("the link of a conversation is built from its id", () => {
  assert.equal(browser.conversationUrl("6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d"),
    "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
});

test("a link is built from a checked id, and from nothing else", () => {
  // A wrong id opens nothing: what is opened is never a stored string.
  assert.equal(browser.conversationUrl("not an id"), null);
  assert.equal(browser.conversationUrl("../../evil"), null);
  assert.equal(browser.conversationUrl("https://evil.example/c/abc"), null);
  assert.equal(browser.conversationUrl(""), null);
  assert.equal(browser.conversationUrl(null), null);
  assert.equal(browser.conversationUrl("short"), null, "too short an id is not one");
});

test("the tabs of a session are read from what the browser lists", () => {
  const listed = browser.parseTabs(JSON.stringify({ data: { tabs: [
    { tabId: "t2", label: "herdr-github-com-o-r-pr-7", url: "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d" },
    { tabId: "t3", label: null, url: "https://chatgpt.com/" },
  ] } }));
  assert.equal(listed.length, 2, "the profile line is not a tab");
  assert.equal(listed[0].id, "t2");
  assert.equal(listed[0].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
  assert.equal(listed[1].id, "t3");
  assert.equal(listed[1].url, "https://chatgpt.com/");
  assert.equal(listed[0].label, "herdr-github-com-o-r-pr-7");
  assert.equal(listed[1].label, null);
});

test("what is not a list of tabs is no tabs", () => {
  assert.equal(browser.parseTabs("").length, 0);
  assert.equal(browser.parseTabs("not json").length, 0);
  assert.equal(browser.parseTabs(JSON.stringify({ data: { tabs: [{}, { tabId: 5 }] } })).length, 0, "a tab without an id is not a tab");
});

test("the tab that was opened is known by its id", () => {
  assert.equal(browser.tabId(JSON.stringify({ data: { tabId: "t9", label: "herdr-o-r-pr-7" } })), "t9");
  assert.equal(browser.tabId(JSON.stringify({ data: {} })), null);
  assert.equal(browser.tabId("not json"), null);
});

test("the tab of a pull request is labelled with it", () => {
  // Two pull requests never share a tab: their labels are not the same.
  const one = browser.tabLabel("github.com/o/r#7"), other = browser.tabLabel("github.com/o/r#8");
  assert.notEqual(one, other);
  assert.ok(one.startsWith("herdr-"));
  // The label is a name, not a path: it must be short enough to be one.
  assert.ok(browser.tabLabel("github.com/o/r@feature/some-long-branch-name").length <= 48);
  // Chrome-use takes letters, digits, a dash and an underscore only, and refuses a
  // label that starts with anything else.
  assert.ok(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(browser.tabLabel("github.com/o/r#7")), "a name chrome-use takes");
  assert.ok(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(browser.tabLabel("github.com/o/r@feature/x")), "and for a branch too");
});

test("the tab of a pull request is found by its label", () => {
  const tabs = browser.parseTabs(JSON.stringify({ data: { tabs: [
    { tabId: "t2", label: "herdr-github-com-o-r-pr-7", url: "https://chatgpt.com/" },
    { tabId: "t3", label: "herdr-github-com-o-r-pr-8", url: "https://chatgpt.com/" },
  ] } }));
  assert.equal(browser.tabLabelled(tabs, "herdr-github-com-o-r-pr-8")?.id, "t3");
  assert.equal(browser.tabLabelled(tabs, "herdr-github-com-o-r-pr-9"), null);
  assert.equal(browser.tabLabelled(tabs, ""), null);
});

