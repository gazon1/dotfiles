// The browser session of a worktree, and the link of a ChatGPT conversation: what the
// panel opens is decided here, before anything is awaited.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl", "parseTabs", "tabFor"]);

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
  const listed = browser.parseTabs("profile: Work (Default) - the only connected profile\n" +
    "→ [t2] [created] Review and plan - https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d\n" +
    "  [t3] [created] ChatGPT - https://chatgpt.com/\n");
  assert.equal(listed.length, 2, "the profile line is not a tab");
  assert.equal(listed[0].id, "t2");
  assert.equal(listed[0].url, "https://chatgpt.com/c/6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d");
  assert.equal(listed[1].id, "t3");
  assert.equal(listed[1].url, "https://chatgpt.com/");
});

test("the tab of a conversation is the tab that holds it", () => {
  const id = "6aa20b3f-c6fc-83e8-9007-e1e3d3a8eb3d";
  const tabs = browser.parseTabs(`  [t2] [created] Review - https://chatgpt.com/c/${id}\n  [t3] [created] ChatGPT - https://chatgpt.com/\n`);
  assert.equal(browser.tabFor(tabs, `https://chatgpt.com/c/${id}`)?.id, "t2");
  // Another conversation, the chatgpt home page, and nothing at all: no tab of them.
  assert.equal(browser.tabFor(tabs, "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555"), null);
  assert.equal(browser.tabFor(tabs, "https://chatgpt.com/"), null);
  assert.equal(browser.tabFor(tabs, "not a link"), null);
});
