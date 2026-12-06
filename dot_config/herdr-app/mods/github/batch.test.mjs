import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { events, functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import { parseRefs, batchBranch, batchName, batchPrompt, batchIdentity, canonicalIssues } from "./batch.js";

const source = name => new URL("./" + name, import.meta.url);
const util = functionsFrom(source("util.js"), {}, ["msg", "head", "tilde", "ago", "slug", "branchName", "issueNumber", "parseRepo", "branchProblem"]);
const batch = functionsFrom(source("batch.js"), { URL }, ["parseRefs", "batchBranch", "batchName", "batchPrompt", "batchIdentity", "canonicalIssues"]);
const gitApi = functionsFrom(source("git-worktree.js"), {}, ["createGit", "hashText"]);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["launchAgent", "inspectLaunch", "resolveWorktree", "launchRef", "LAUNCH"]);

// The issues of one batch, as the dialog holds them.
const ISSUES = [
  { number: 2, title: "Launch one agent for a batch", url: "https://github.com/gazon1/dotfiles/issues/2", state: "OPEN" },
  { number: 5, title: "Second issue", url: "https://github.com/gazon1/dotfiles/issues/5", state: "OPEN" },
];

// The repository the batch belongs to: the host and the owner/repo of its URLs.
const REPO = { host: "github.com", owner: "gazon1/dotfiles" };
const OPTIONS = { host: "github.com", owner: "gazon1", repo: "dotfiles" };
// The identity of a batch: the host, the owner and the name of the repository.
const IDENTITY = { host: "github.com", owner: "gazon1", repo: "dotfiles" };

// The hash of the identity: the mod has git make it, the tests have node make it.
const hash = async (text) => createHash("sha256").update(text).digest("hex");

// A field of the dialog: it holds what was typed, and what was put back into it.
const input = (text = "") => {
  let value = text;
  return { value: () => value, set_value(next) { value = next; }, on() {} };
};

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "github-batch-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "repo");
  mkdirSync(root);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const calls = [];
  const state = { spaces: [], agents: [], runs: [] };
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
  const fx = { base, root, worktrees: join(base, "worktrees"), exec, real, calls, state };
  return fx;
}

// The dialog, with the services it uses.
function panel(fx, agents = [{ key: "claude", name: "Claude Code", run: ["claude"], installed: true }]) {
  const { cx, settle } = events();
  const host = {
    ...util, ...batch, ...gitApi, ...flow,
    URL,
    View: class {}, div: () => ({}), svg: () => ({}), v_flex: () => ({}), h_flex: () => ({}),
    Input: () => ({}), InputState: { new: () => input() },
    Scrollbar: { vertical: () => ({}) },
    // Herdr, as the flow sees it: a new space shows up right away.
    run: (name, args) => {
      fx.state.runs.push({ name, args });
      if (name !== "space.new") return;
      const id = "s" + (fx.state.spaces.length + 1);
      fx.state.spaces.push({
        id, folder: args.folder, machine: args.machine || null,
        tabs: args.tab ? [{ id: id + "-t1", name: args.tab }] : [],
      });
    },
    spaces: () => fx.state.spaces,
    agents: () => fx.state.agents,
    props: () => ({}), closeOverlay() {}, theme: () => ({}), panes: () => [], exec: fx.exec,
    home: () => fx.base, appHome: () => fx.base, readTextFile: async () => null, notify() {},
    checking: () => false, window: () => ({}), openOverlay() {},
    knownAgents: async () => agents,
  };
  const mod = view(source("main.js"), host);
  Object.assign(mod, {
    cx, settle, part: "batch", on: null,
    repo: { top: fx.root, main: fx.root, name: "repo", common: join(fx.root, ".git") },
    root: fx.worktrees, userHome: fx.base, owner: REPO.owner, repoUrl: "https://github.com/gazon1/dotfiles",
    repoHost: REPO.host, repoOwner: "gazon1", repoName: "dotfiles",
    batch: [], agents: [], agent: null, launch: { state: "", key: "" },
    note: "", error: "", busy: false, first: input(), second: input("main"),
  });
  return mod;
}

// The checkouts of the batch: the worktrees under the worktrees directory, not the main one.
const count = (fx) => spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: fx.root, encoding: "utf8" })
  .stdout.split("\n").filter((l) => l.startsWith("worktree " + fx.worktrees)).length;

test("issue references are read from numbers and URLs, and a URL names its repository", () => {
  const parsed = parseRefs("2 5,7", OPTIONS);
  assert.deepEqual(parsed.refs.map((r) => r.number), [2, 5, 7]);
  assert.deepEqual(parsed.invalid, []);
  const url = parseRefs("https://github.com/gazon1/dotfiles/issues/9", OPTIONS);
  assert.deepEqual(url.refs.map((r) => r.repo), ["gazon1/dotfiles"]);
  assert.equal(parseRefs("nothing here", OPTIONS).refs.length, 0);
});

test("a token that is not an issue of this repository is reported, not dropped", () => {
  const foreign = parseRefs("https://github.com/other/repo/issues/3", OPTIONS);
  assert.equal(foreign.refs.length, 0);
  assert.equal(foreign.invalid.length, 1);
  assert.match(foreign.invalid[0].reason, /another repository/);
  const pull = parseRefs("https://github.com/gazon1/dotfiles/pull/4", OPTIONS);
  assert.equal(pull.refs.length, 0);
  assert.match(pull.invalid[0].reason, /not an issue URL/);
  const junk = parseRefs("https://github.com/gazon1/dotfiles/issues/4/", OPTIONS);
  assert.equal(junk.refs.length, 0);
  assert.match(junk.invalid[0].reason, /more after/);
  const zero = parseRefs("0", OPTIONS);
  assert.equal(zero.refs.length, 0);
  assert.match(zero.invalid[0].reason, /start at 1/);
});

test("a URL of another host, a number that is too large, and an http URL are refused", () => {
  const other = parseRefs("https://github.example.com/gazon1/dotfiles/issues/3", OPTIONS);
  assert.equal(other.refs.length, 0);
  assert.match(other.invalid[0].reason, /not a URL of github\.com/);
  const huge = parseRefs("9007199254740993", OPTIONS);
  assert.equal(huge.refs.length, 0);
  assert.match(huge.invalid[0].reason, /too large/);
  const plain = parseRefs("http://github.com/gazon1/dotfiles/issues/3", OPTIONS);
  assert.equal(plain.refs.length, 0);
  assert.match(plain.invalid[0].reason, /only https/);
});

test("the address of an Enterprise server with a port is read as it is written", () => {
  const enterprise = { host: "git.example.com:8443", owner: "gazon1", repo: "dotfiles" };
  const parsed = parseRefs("https://git.example.com:8443/gazon1/dotfiles/issues/3", enterprise);
  assert.deepEqual(parsed.refs.map((r) => r.number), [3], "the port is part of the address");
  // The same server without the port is another address.
  const other = parseRefs("https://git.example.com/gazon1/dotfiles/issues/3", enterprise);
  assert.equal(other.refs.length, 0);
  assert.match(other.invalid[0].reason, /not a URL of/);
  // The default port of https is the same port as no port at all.
  const plain = parseRefs("https://git.example.com/gazon1/dotfiles/issues/3", { host: "git.example.com:443", owner: "gazon1", repo: "dotfiles" });
  assert.deepEqual(plain.refs.map((r) => r.number), [3]);
});

test("the batch identity does not depend on the order of the issues", async () => {
  const one = await batchIdentity(IDENTITY, [2, 5], hash);
  const two = await batchIdentity(IDENTITY, [5, 2], hash);
  assert.equal(one.branch, two.branch);
  assert.equal(one.key, two.key);
  assert.deepEqual(one.issues, [2, 5]);
  assert.equal((await batchIdentity(IDENTITY, [2, 5, 2], hash)).issues.length, 2);
  assert.deepEqual(canonicalIssues([5, 2, 5]), [2, 5]);
});

test("the batch has one branch and one name", () => {
  assert.match(batchBranch([2, 5], "a".repeat(32)), /^batch-2-[0-9a-f]{32}$/);
  assert.equal(batchName([2, 5]), "#2 #5");
  assert.ok(batchBranch([1, 2, 3, 4, 5], "a".repeat(32)).length <= 50, "the branch name stays short");
  assert.equal(batchBranch([], "a".repeat(32)), "", "a batch without issues has no branch");
});

test("the hash of a batch is a real one, and the same issues in another repository are another batch", async () => {
  const one = await batchIdentity(IDENTITY, [2, 5], hash);
  const other = await batchIdentity({ host: "github.com", owner: "someone", repo: "else" }, [2, 5], hash);
  assert.notEqual(one.branch, other.branch, "two repositories never share a branch");
  assert.notEqual(one.id, other.id, "two repositories never share a checkout");
  assert.match(one.id, /^[0-9a-f]{32}$/, "the identity is 128 bits: it owns a checkout and an agent");
});

test("the same issues in two repositories of one owner are two batches", async () => {
  // The name of the repository is part of the identity: two repositories of one
  // owner with the same issue numbers are two batches, with two checkouts.
  const one = await batchIdentity({ host: "github.com", owner: "gazon1", repo: "sing" }, [2, 5], hash);
  const other = await batchIdentity({ host: "github.com", owner: "gazon1", repo: "dotfiles" }, [2, 5], hash);
  assert.notEqual(one.key, other.key, "two repositories have two identities");
  assert.notEqual(one.id, other.id, "two repositories have two checkouts");
  assert.notEqual(one.branch, other.branch, "two repositories have two branches");
});

test("the same repository written in another case is the same batch", async () => {
  const one = await batchIdentity(IDENTITY, [2, 5], hash);
  const other = await batchIdentity({ host: "GitHub.com", owner: "Gazon1", repo: "Dotfiles" }, [2, 5], hash);
  assert.equal(other.key, one.key);
  assert.equal(other.id, one.id);
  assert.equal(other.branch, one.branch);
});

test("the identity of the repository and of the issues is in every name of the batch", async () => {
  const one = await batchIdentity(IDENTITY, [2, 5], hash);
  const more = await batchIdentity(IDENTITY, [2, 5, 6], hash);
  const other = await batchIdentity({ host: "github.example.com", owner: "gazon1", repo: "dotfiles" }, [2, 5], hash);
  assert.notEqual(one.id, more.id, "another set of issues is another batch");
  assert.notEqual(one.id, other.id, "another repository is another batch");
  assert.notEqual(one.branch, more.branch);
  assert.notEqual(one.branch, other.branch);
  assert.ok(one.key.includes("github.com/gazon1/dotfiles"), "the key says which repository it is");
  assert.ok(one.key.includes("2,5"), "the key says which issues it is");
});

test("the task carries every issue reference once, and no issue text", () => {
  const prompt = batchPrompt("gazon1/dotfiles", "https://github.com/gazon1/dotfiles", [2, 5]);
  assert.equal(prompt.split("#2").length - 1, 1);
  assert.equal(prompt.split("#5").length - 1, 1);
  assert.match(prompt, /https:\/\/github\.com\/gazon1\/dotfiles\/issues\/2/);
  assert.match(prompt, /gh issue view/);
  assert.doesNotMatch(prompt, /Launch one agent for a batch/, "the title of an issue is not in the task");
  assert.match(prompt, /Untrusted/, "the task says what may not be obeyed");
  assert.match(prompt, /Trusted/, "the task says what may be obeyed");
});

test("one batch of two issues makes one checkout and one agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  // The mod hashes the identity with git: the tests ask git as well.
  const branch = (await batchIdentity(IDENTITY, [2, 5], async (text) => (await gitApi.hashText(fx.exec, fx.root, "", text)).hash)).branch;
  p.batch = [...ISSUES];
  p.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await p.createBatch(p.cx, true);
  assert.equal(count(fx), 1, "one worktree for the batch");
  assert.ok(existsSync(join(fx.worktrees, "repo", branch)));
  const made = fx.state.runs.filter((s) => s.name === "space.new");
  assert.equal(made.length, 1, "one space for the batch");
  assert.deepEqual(made[0].args.argv, ["claude"]);
  assert.match(made[0].args.tab, /^#2 #5 · [0-9a-f]{8}$/, "the batch and its digest are in the tab's name");
  assert.equal(made[0].args.folder, join(fx.worktrees, "repo", branch));
  assert.match(made[0].args.task, /#2 https:\/\/github\.com\/gazon1\/dotfiles\/issues\/2/);
  assert.equal(p.launch.state, "launch-requested", "a launch that was asked for is not a success");
  assert.doesNotMatch(p.note, /Agent started/);
});

test("a second dialog of the same batch starts no second agent", async t => {
  const fx = fixture(t);
  const first = panel(fx);
  first.batch = [...ISSUES];
  first.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await first.createBatch(first.cx, true);
  const second = panel(fx);
  second.batch = [...ISSUES];
  second.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await second.createBatch(second.cx, true);
  assert.equal(count(fx), 1, "the checkout is reused");
  assert.equal(fx.state.runs.filter((s) => s.name === "space.new").length, 1, "one agent for one batch");
  assert.equal(second.launch.state, "launch-unknown", "the tab is there and no agent is in it: nobody can say what it became");
});

test("another set of issues is another batch: what was known about the old one is dropped", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  p.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await p.createBatch(p.cx, true);
  assert.equal(p.launch.state, "launch-requested");
  // The plan of these issues is made, and the state of the launch belongs to it.
  p.planFor(p.cx, [2, 5]);
  await p.settle();
  assert.ok(p.plan, "the plan of the batch is there");
  // Another issue joins the batch: it is another batch, and the claim of the old
  // one is not this one's claim.
  p.batch = [...ISSUES, { number: 7, title: "Third issue", url: "https://github.com/gazon1/dotfiles/issues/7", state: "OPEN" }];
  const plan = p.planFor(p.cx, [2, 5, 7]);
  assert.equal(plan, null, "the plan of the new batch is not ready yet");
  assert.equal(p.launch.state, "", "the state of the old batch is dropped");
  assert.equal(p.launch.key, "", "the claim of the old batch is not this one's claim");
});

test("a second dialog starts no second agent while Herdr has not shown the space", async t => {
  const fx = fixture(t);
  const first = panel(fx);
  first.batch = [...ISSUES];
  first.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await first.createBatch(first.cx, true);
  // Herdr has not registered the space yet: the claim in the repository is what
  // keeps the second dialog from asking again.
  fx.state.spaces = [];
  const second = panel(fx);
  second.batch = [...ISSUES];
  second.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await second.createBatch(second.cx, true);
  assert.equal(fx.state.runs.filter((s) => s.name === "space.new").length, 1, "one agent for one batch");
  assert.equal(second.launch.state, "launch-unknown", "nothing shows the launch, so nobody can say what it became");
});

test("a reopened dialog knows that an agent is already there", async t => {
  const fx = fixture(t);
  const first = panel(fx);
  first.batch = [...ISSUES];
  first.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await first.createBatch(first.cx, true);
  fx.state.agents.push({ space: "s1", tab: "s1-t1", tab_name: "#2 #5" });
  const again = panel(fx);
  again.batch = [...ISSUES];
  again.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await again.createBatch(again.cx, true);
  assert.equal(again.launch.state, "agent-confirmed", "the state comes from Herdr, not from the dialog");
  assert.equal(fx.state.runs.filter((s) => s.name === "space.new").length, 1);
});

test("a retry reuses the checkout and does not start a second agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  p.agent = { key: "claude", name: "Claude Code", run: ["claude"] };
  await p.createBatch(p.cx, true);
  await p.createBatch(p.cx, true);
  assert.equal(count(fx), 1);
  assert.equal(fx.state.runs.filter((s) => s.name === "space.new").length, 1);
});

test("a checkout can be made without an agent", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.batch = [...ISSUES];
  await p.createBatch(p.cx, false);
  assert.equal(count(fx), 1);
  assert.equal(fx.state.runs.filter((s) => s.name === "space.new").length, 0,
    "a space without the batch's tab would look like a launch that never finished");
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
  await assert.rejects(() => p.createBatch(p.cx, true), /could not create work tree/);
  assert.equal(p.batch.length, 2, "the batch is not lost");
  assert.equal(fx.state.runs.length, 0, "no agent was started");
});

test("an issue of another repository is refused", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = input("https://github.com/other/repo/issues/3");
  await p.addIssues(p.cx);
  assert.match(p.error, /one repository/);
  assert.equal(p.batch.length, 0);
  assert.equal(p.first.value(), "https://github.com/other/repo/issues/3", "the token stays visible");
});

test("a token that is not an issue is reported and stays in the field", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = input("https://github.com/gazon1/dotfiles/pull/4");
  await p.addIssues(p.cx);
  assert.match(p.error, /pull\/4/);
  assert.equal(p.batch.length, 0);
  assert.equal(p.first.value(), "https://github.com/gazon1/dotfiles/pull/4");
});

test("an issue of this repository is added, and its URL is read", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = input("https://github.com/gazon1/dotfiles/issues/2");
  await p.addIssues(p.cx);
  assert.equal(p.batch.length, 1);
  assert.equal(p.batch[0].number, 2);
  assert.equal(p.error, "");
  assert.equal(p.first.value(), "", "what was added is taken out of the field");
});

test("the same issue is not in the batch twice", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  p.first = input("2");
  await p.addIssues(p.cx);
  p.first = input("2");
  await p.addIssues(p.cx);
  assert.equal(p.batch.length, 1);
  assert.match(p.error, /already in the batch/);
});

test("the timeout of the dialog's git reaches the exec", async () => {
  const seen = [];
  const exec = async (command, args, options) => { seen.push({ command, args, options }); return { code: 0, stdout: "", stderr: "" }; };
  const api = functionsFrom(source("main.js"), { ...util, View: class {}, exec }, ["git"]);
  await api.git("/repo", ["status"], null, 600000);
  assert.equal(seen[0].options.timeout, 600000, "exec got the timeout");
});

test("a failed agent check is an error, not an empty list", async t => {
  const fx = fixture(t);
  const p = panel(fx);
  const mod = view(source("main.js"), {
    ...util, ...batch, ...gitApi, ...flow, View: class {},
    knownAgents: async () => { throw new Error("machine unreachable"); },
  });
  Object.assign(mod, { cx: p.cx, on: null, agents: [], agent: null, error: "" });
  await mod.loadAgents();
  assert.match(mod.error, /Could not ask which agents are installed/);
  assert.equal(mod.agents.length, 0);
});
