import assert from "node:assert/strict";
import test from "node:test";
import { agentName, launchAgent, runningIn, sendToAgent, shellQuote, taskPrompt } from "./agent-target.js";

const spaces = [
  { machine: null, tabs: [{ id: "tab-main" }, { id: "tab-other" }] },
  { machine: "laptop", tabs: [{ id: "tab-remote" }] },
];
const agents = [
  { address: "t1", tab_name: "Fix parser", program: { name: "Agent A" }, status: "working" },
  { address: "t2", tab_name: "Second", program: { name: "Agent B" }, status: "idle" },
  { address: "t3", tab_name: "Other project", program: { name: "Agent C" }, status: "idle" },
  { address: "laptop/t4", tab_name: "Remote", program: { name: "Agent D" }, status: "idle" },
];
const panes = [
  { terminal: "t1", tab: "tab-main", cwd: "/work/repo/subdir" },
  { terminal: "t2", tab: "tab-main", cwd: "/work/repo" },
  { terminal: "t3", tab: "tab-other", cwd: "/work/elsewhere" },
  { terminal: "laptop/t4", tab: "tab-remote", cwd: "/work/repo" },
];

test("locality comes from the owning space, and canonical paths are compared", async () => {
  const canonicalize = async (value) => value.replace("/work/link", "/work/repo");
  const found = await runningIn(agents, panes, spaces, "/work/link", canonicalize);
  assert.deepEqual(found.map((agent) => agent.address), ["t1", "t2"]);
  assert.deepEqual(found.map(agentName), ["Fix parser", "Second"]);
});

test("a prefix without a path boundary is not the same project", async () => {
  const local = [{ terminal: "t1", tab: "tab-main", cwd: "/work/repository" }];
  assert.deepEqual(await runningIn([agents[0]], local, spaces, "/work/repo"), []);
});

test("multiple running agents stay separate options; no default target is chosen", async () => {
  const found = await runningIn(agents, panes, spaces, "/work/repo");
  assert.equal(found.length, 2);
  assert.deepEqual(found.map((agent) => agent.address), ["t1", "t2"]);
});

test("agent delivery succeeds only after Herdr accepts the send", async () => {
  const focused = [];
  const result = await sendToAgent({
    agent: agents[0],
    prompt: "work",
    send: async () => ({ code: 0, stdout: "", stderr: "" }),
    focus: async (address) => focused.push(address),
  });
  assert.equal(result.warning, null);
  assert.deepEqual(focused, ["t1"]);
});

test("a failed send throws before a success notification can be shown", async () => {
  await assert.rejects(() => sendToAgent({
    agent: agents[0],
    prompt: "work",
    send: async () => ({ code: 1, stdout: "", stderr: "no such agent" }),
    focus: async () => { throw new Error("must not focus"); },
  }), /no such agent/);
});

test("focus failure is reported separately from successful delivery", async () => {
  const result = await sendToAgent({
    agent: agents[0],
    prompt: "work",
    send: async () => ({ code: 0, stdout: "", stderr: "" }),
    focus: async () => { throw new Error("pane gone"); },
  });
  assert.match(result.warning, /Sent, but focus failed/);
});

test("a failed launch throws; a successful one returns", () => {
  assert.doesNotThrow(() => launchAgent({ launch: () => null, args: {} }));
  assert.throws(() => launchAgent({ launch: () => { throw new Error("space.new failed"); }, args: {} }), /space\.new failed/);
});

test("a task prompt includes the exact command only when one was verified", () => {
  const item = { text: "fix it's parser", due: "2026-12-10" };
  const command = `/home/me/.herdr-app/mods/over9k-todos/todo.mjs done --project /work/repo -- ${shellQuote("id-12345678")}`;
  const withCommand = taskPrompt(item, () => command);
  assert.match(withCommand, /todo\.mjs done/);
  assert.match(withCommand, /do not claim it is done before/i);
  const without = taskPrompt(item, null);
  assert.doesNotMatch(without, /todo\.mjs/);
  assert.match(without, /Leave this item open/i);
});

test("shell quoting keeps an exact local command safe", () => {
  assert.equal(shellQuote("it's here"), "'it'\\''s here'");
});
