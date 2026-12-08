import assert from "node:assert/strict";
import test from "node:test";
import { agentName, local, runningIn, shellQuote, taskPrompt } from "./agent-target.js";

test("only local, unambiguous running agents are offered for a project", () => {
  const agents = [
    { address: "t1", tab_name: "Fix parser", program: { name: "Agent A" }, status: "working" },
    { address: "laptop/t2", tab_name: "Remote copy", program: { name: "Agent B" }, status: "idle" },
    { address: "t3", tab_name: "Other project", program: { name: "Agent C" }, status: "idle" },
  ];
  const panes = [
    { terminal: "t1", cwd: "/work/repo/subdir" },
    { terminal: "laptop/t2", cwd: "/work/repo" },
    { terminal: "t3", cwd: "/work/elsewhere" },
  ];
  assert.equal(local("t1"), true);
  assert.equal(local("laptop/t2"), false);
  assert.deepEqual(runningIn(agents, panes, "/work/repo").map((agent) => agent.address), ["t1"]);
  assert.deepEqual(runningIn(agents, panes, "/work/repo").map(agentName), ["Fix parser"]);
});

test("multiple running agents stay separate options; no default target is chosen", () => {
  const agents = [
    { address: "t1", program: { name: "Agent A" } },
    { address: "t2", program: { name: "Agent B" } },
  ];
  const panes = [
    { terminal: "t1", cwd: "/work/repo" },
    { terminal: "t2", cwd: "/work/repo" },
  ];
  const found = runningIn(agents, panes, "/work/repo");
  assert.equal(found.length, 2);
  assert.deepEqual(found.map(agentName), ["Agent A", "Agent B"]);
});

test("a task prompt includes the exact command only when one was tested", () => {
  const item = { text: "fix it's parser", due: "2026-12-10" };
  const command = `/home/me/.config/herdr-app/mods/over9k-todos/todo.mjs done ${shellQuote(item.text)} --project /work/repo`;
  const withCommand = taskPrompt(item, () => command);
  assert.match(withCommand, /fix it's parser/);
  assert.match(withCommand, /todo\.mjs done/);
  assert.match(withCommand, /do not claim it is done before/i);
  const without = taskPrompt(item, null);
  assert.doesNotMatch(without, /todo\.mjs/);
  assert.match(without, /Leave this item open/i);
});

test("shell quoting keeps an exact local command safe", () => {
  assert.equal(shellQuote("it's here"), "'it'\\''s here'");
});
