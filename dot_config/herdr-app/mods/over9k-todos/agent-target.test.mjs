import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { agentName, launchAgent, runningIn, sendToAgent, taskPrompt } from "./agent-target.js";
import { resolveProject } from "./store.mjs";

const git = promisify(execFile);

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
  const identityOf = async (value) => ({ identity: value.replace("/work/link", "/work/repo"), git: false });
  const found = await runningIn(agents, panes, spaces, "/work/link", identityOf, canonicalize);
  assert.deepEqual(found.map((agent) => agent.address), ["t1", "t2"]);
  assert.deepEqual(found.map(agentName), ["Fix parser", "Second"]);
});

test("a prefix without a path boundary is not the same project", async () => {
  const local = [{ terminal: "t1", tab: "tab-main", cwd: "/work/repository" }];
  const identityOf = async (value) => ({ identity: value, git: false });
  assert.deepEqual(await runningIn([agents[0]], local, spaces, "/work/repo", identityOf), []);
});

test("multiple running agents stay separate options; no default target is chosen", async () => {
  const identityOf = async (value) => ({ identity: value, git: false });
  const found = await runningIn(agents, panes, spaces, "/work/repo", identityOf);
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

test("a task prompt leaves completion open when the agent environment is unverified", () => {
  const item = { text: "fix it's parser", due: "2026-12-10" };
  const prompt = taskPrompt(item);
  assert.doesNotMatch(prompt, /todo\.mjs/);
  assert.match(prompt, /Leave this item open/i);
});

test("agents match by Git identity across roots, subdirectories, symlinks and worktrees", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "over9k-agent-match-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo"), worktree = path.join(root, "worktree"), neighbor = path.join(root, "neighbor"), link = path.join(root, "link");
  await fs.mkdir(path.join(repo, "src"), { recursive: true });
  await git("git", ["init", "-q"], { cwd: repo });
  await git("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  await git("git", ["config", "user.name", "Test"], { cwd: repo });
  await fs.writeFile(path.join(repo, "README"), "test\n");
  await git("git", ["add", "README"], { cwd: repo });
  await git("git", ["commit", "-qm", "init"], { cwd: repo });
  await git("git", ["worktree", "add", "-q", "-b", "other", worktree], { cwd: repo });
  await fs.mkdir(neighbor);
  await git("git", ["init", "-q"], { cwd: neighbor });
  await fs.symlink(repo, link);

  const list = [
    { address: "root", tab: "tab", cwd: repo },
    { address: "sub", tab: "tab", cwd: path.join(repo, "src") },
    { address: "worktree", tab: "tab", cwd: worktree },
    { address: "link", tab: "tab", cwd: path.join(link, "src") },
    { address: "neighbor", tab: "tab", cwd: neighbor },
  ];
  const localSpaces = [{ machine: null, tabs: [{ id: "tab" }] }];
  const identityOf = async (folder) => {
    const project = await resolveProject(folder, path.join(root, "data"));
    return { identity: project.identity, identityPath: project.identityPath, git: project.git };
  };
  const found = await runningIn(list, list.map((pane) => ({ terminal: pane.address, tab: pane.tab, cwd: pane.cwd })), localSpaces, path.join(repo, "src"), identityOf, (value) => fs.realpath(value));
  assert.deepEqual(found.map((agent) => agent.address), ["root", "sub", "worktree", "link"]);
});

test("non-Git agents still use canonical containment with a path boundary", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "over9k-agent-plain-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const plain = path.join(root, "plain"), link = path.join(root, "link");
  await fs.mkdir(path.join(plain, "sub"), { recursive: true });
  await fs.symlink(plain, link);
  const list = [
    { address: "sub", tab: "tab", cwd: path.join(plain, "sub") },
    { address: "link", tab: "tab", cwd: path.join(link, "sub") },
    { address: "parent", tab: "tab", cwd: root },
  ];
  const identityOf = async (folder) => {
    const project = await resolveProject(folder, path.join(root, "data"));
    return { identity: project.identity, identityPath: project.identityPath, git: project.git };
  };
  const found = await runningIn(list, list.map((pane) => ({ terminal: pane.address, tab: pane.tab, cwd: pane.cwd })), [{ machine: null, tabs: [{ id: "tab" }] }], plain, identityOf, (value) => fs.realpath(value));
  assert.deepEqual(found.map((agent) => agent.address), ["sub", "link"]);
});
