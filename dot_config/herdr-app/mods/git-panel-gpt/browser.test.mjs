// The browser session of a worktree, and the link of a ChatGPT conversation: what the
// panel opens is decided here, before anything is awaited.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const browser = functionsFrom(new URL("./browser.js", import.meta.url), {}, ["sessionName", "conversationId", "conversationUrl"]);

test("two worktrees that end the same get sessions of their own", () => {
  const a = browser.sessionName("/home/user/project-a/worktree");
  const b = browser.sessionName("/home/user/project-b/worktree");
  assert.notEqual(a, b);
  assert.ok(a.startsWith("git-panel-project-a-worktree-"));
  assert.ok(b.startsWith("git-panel-project-b-worktree-"));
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
