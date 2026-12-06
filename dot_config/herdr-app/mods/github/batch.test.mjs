import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import { parseRefs, batchBranch, batchName, batchPrompt } from "./batch.js";

const source = name => new URL("./" + name, import.meta.url);
const util = functionsFrom(source("util.js"), {}, ["msg", "head", "tilde", "ago", "slug", "branchName", "issueNumber", "parseRepo", "branchProblem"]);
const batch = functionsFrom(source("batch.js"), {}, ["parseRefs", "batchBranch", "batchName", "batchPrompt"]);

// The issues of one batch, as the dialog holds them.
const ISSUES = [
  { number: 2, title: "Launch one agent for a batch", url: "https://github.com/gazon1/dotfiles/issues/2", state: "OPEN" },
  { number: 5, title: "Second issue", url: "https://github.com/gazon1/dotfiles/issues/5", state: "OPEN" },
];

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "github-batch-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  mkdirSync(root);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const calls = [], spaces = [];
  const real = (command, args, { cwd, on } = {}) => {
    calls.push({ command, args });
    if (command === "gh") {
      const number = Number(args[2]);
      const issue = ISSUES.find((i) => i.number === number);
      if (!issue) return { code: 1, stdout: "", stderr: "no such issue" };
      return { code: 0, stdout: JSON.stringify({ number: issue.number, title: issue.title, state: issue.state, url: issue.url }), stderr: "" };
    }
    const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-qb", "main");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Initial", "--allow-empty");
  const exec = (command, args, opts) => fx.real(command, args, opts);
  const fx = { base, root, worktrees: join(base, "worktrees"), exec, real, calls, spaces };
  return fx;
}

// The dialog, with the services it uses.
function panel(fx, agents = [{ key: "claude", name: "Claude Code", run: ["claude"], installed: true }]) {
  const { cx } = events();
  const host = {
    ...util, ...batch,
    View: class {}, div: () => ({}), svg: () => ({}), v_flex: () => ({}), h_flex: () => ({}),
    Input: () => ({}), InputState: { new: () => ({ value: () => "", set_value() {}, on() {} }) },
    Scrollbar: { vertical: () => ({}) },
    run: (name, args) => { fx.spaces.push({ name, args }); },
    props: () => ({}), closeOverlay() {}, theme: () => ({}), panes: () => [], exec: fx.exec,
    home: () => fx.base, appHome: () => fx.base, readTextFile: async () => null, notify() {},
    checking: () => false, window: () => ({}), openOverlay() {},
    knownAgents: async () => agents,
  };
  const mod = view(source("main.js"), host);
  Object.assign(mod, {
    cx, part: "batch", on: null, repo: { top: fx.root, main: fx.root, name: "repo" },
    root: fx.worktrees, userHome: fx.base, owner: "gazon1/dotfiles", repoUrl: "https://github.com/gazon1/dotfiles",
    batch: [], agents: [], agent: null, launched: false, note: "", error: "", busy: false,
    first: { value: () => "", set_value() {} }, second: { value: () => "main", set_value() {} },
  });
  return mod;
}

// The checkouts of the batch: the worktrees under the worktrees directory, not the main one.
const count = (fx) => spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: fx.root, encoding: "utf8" })
  .stdout.split("\n").filter((l) => l.startsWith("worktree " + fx.worktrees)).length;

test("issue references are read from numbers and URLs, and a URL names its repository", () => {
  assert.deepEqual(parseRefs("2 5,7").map((r) => r.number), [2, 5, 7]);
  assert.deepEqual(parseRefs("https://github.com/gazon1/dotfiles/issues/9").map((r) => r.repo), ["gazon1/dotfiles"]);
  assert.deepEqual(parseRefs("nothing here"), []);
});

test("the batch has one branch and one name", () => {
  assert.equal(batchBranch([2, 5]), "batch-2-5");
  assert.equal(batchName([2, 5]), "#2 #5");
});

test("the task carries every issue reference once, and no issue text", () => {
  const prompt = batchPrompt("gazon1/dotfiles", "https://github.com/gazon1/dotfiles", [2, 5]);
  assert.equal(prompt.split("#2").length - 1, 1);
  assert.equal(prompt.split("#5").length - 1, 1);
  assert.match(prompt, /https:\/\/github\.com\/gazon1\/dotfiles\/issues\/2/);
  assert.match(prompt, /gh issue view/);
  assert.doesNotMatch(prompt, /Launch one agent for a batch/, "the title of an issue is not in the task");
});

test("one batch of two issues makes one checkout and one agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  p.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await p.createBatch(true);
  assert.equal(count(fx), 1, "one worktree for the batch");
  assert.ok(existsSync(join(fx.worktrees, "repo", "batch-2-5")));
  const made = fx.spaces.filter((s) => s.name === "space.new");
  assert.equal(made.length, 1, "one space for the batch");
  assert.deepEqual(made[0].args.argv, ["claude"]);
  assert.equal(made[0].args.tab, "#2 #5", "the batch is in the tab's name");
  assert.equal(made[0].args.folder, join(fx.worktrees, "repo", "batch-2-5"));
  assert.match(made[0].args.task, /#2 https:\/\/github\.com\/gazon1\/dotfiles\/issues\/2/);
  assert.equal(p.launched, true);
});

test("a retry reuses the checkout and does not start a second agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  p.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await p.createBatch(true);
  await assert.rejects(() => p.createBatch(true), /already started/);
  assert.equal(count(fx), 1);
  assert.equal(fx.spaces.filter((s) => s.name === "space.new").length, 1);
});

test("a checkout can be made without an agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  await p.createBatch(false);
  assert.equal(count(fx), 1);
  assert.equal(fx.spaces.filter((s) => s.name === "space.new").length, 1);
  assert.equal(fx.spaces[0].args.argv, undefined, "no agent is started");
});

test("a failed checkout keeps the batch and starts no agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  const git = fx.real;
  fx.real = (command, args, opts = {}) => {
    if (command === "git" && args[1] === "add") return { code: 1, stdout: "", stderr: "fatal: could not create work tree" };
    return git(command, args, opts);
  };
  p.batch = [...ISSUES];
  await assert.rejects(() => p.createBatch(true), /could not create work tree/);
  assert.equal(p.batch.length, 2, "the batch is not lost");
  assert.equal(fx.spaces.length, 0, "no agent was started");
});

test("an issue of another repository is refused", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = { value: () => "https://github.com/other/repo/issues/3", set_value() {} };
  await p.addIssues();
  assert.match(p.error, /one repository/);
  assert.equal(p.batch.length, 0);
});

test("the same issue is not in the batch twice", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = { value: () => "2", set_value() {} };
  await p.addIssues();
  await p.addIssues();
  assert.equal(p.batch.length, 1);
  assert.match(p.error, /already in the batch/);
});

test("a failed agent check is an error, not an empty list", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  const mod = view(source("main.js"), {
    ...util, ...batch, View: class {},
    knownAgents: async () => { throw new Error("machine unreachable"); },
  });
  Object.assign(mod, { cx: p.cx, on: null, agents: [], agent: null, error: "" });
  await mod.loadAgents();
  assert.match(mod.error, /Could not ask which agents are installed/);
  assert.equal(mod.agents.length, 0);
});
