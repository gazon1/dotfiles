import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "findSpace", "inspectLaunch", "launchAgent", "LAUNCH"]);

const PLAN = {
  repoTop: "/repo", commonDir: "/repo/.git", branch: "batch-2-5", path: "/wt/batch-2-5",
  base: "main", machine: "", tab: "#2 #5", argv: ["claude"], task: "task",
};

// A git that says what the test needs it to say.
const fakeGit = (over = {}) => ({
  worktrees: async () => ({ status: "ok", error: "", list: [] }),
  inspectCheckout: async () => ({ status: "ok", exists: false, top: "", branch: "", common: "" }),
  branchExists: async () => ({ status: "ok", exists: false, error: "" }),
  branchOrigin: async () => ({ status: "ok", base: null, error: "" }),
  resolveRef: async () => ({ status: "ok", sha: "sha-main", error: "" }),
  addWorktree: async () => ({ status: "ok", error: "" }),
  ...over,
});

test("a worktree list that failed stops the flow", async () => {
  let added = false;
  const git = fakeGit({
    worktrees: async () => ({ status: "error", error: "git broke", list: [] }),
    addWorktree: async () => { added = true; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "error");
  assert.match(made.error, /git broke/);
  assert.equal(added, false, "nothing was made on top of an unknown state");
});

test("a checkout of another repository is a conflict", async () => {
  const git = fakeGit({
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: PLAN.branch, head: "abc" }] }),
    inspectCheckout: async () => ({ status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: "/other/.git" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /another repository/);
});

test("a checkout on another branch is a conflict", async () => {
  const git = fakeGit({
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: PLAN.branch, head: "abc" }] }),
    inspectCheckout: async () => ({ status: "ok", exists: true, top: PLAN.path, branch: "main", common: PLAN.commonDir }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /not on it/);
});

test("a branch from another base is a conflict, the base does not change silently", async () => {
  const git = fakeGit({
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    branchOrigin: async () => ({ status: "ok", base: "other", error: "" }),
    resolveRef: async (_cwd, ref) => ({ status: "ok", sha: ref === "other" ? "sha-other" : "sha-main", error: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /does not continue from main/);
});

test("a branch from the same base continues the batch", async () => {
  let added = null;
  const git = fakeGit({
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    branchOrigin: async () => ({ status: "ok", base: "main", error: "" }),
    addWorktree: async (_cwd, opts) => { added = opts; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok");
  assert.equal(added.base, null, "the branch keeps its own base");
});

test("a new branch is made from the base", async () => {
  let added = null;
  let there = false;
  const git = fakeGit({
    addWorktree: async (_cwd, opts) => { added = opts; there = true; return { status: "ok", error: "" }; },
    // The checkout is not there before the worktree is made, and it is on the
    // branch afterwards.
    inspectCheckout: async () => (there
      ? { status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: PLAN.commonDir }
      : { status: "ok", exists: false, top: "", branch: "", common: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok");
  assert.equal(added.base, "main");
});

// Herdr, as the flow sees it.
const fakeHerdr = (state = {}) => ({
  spaces: () => state.spaces || [],
  agents: () => state.agents || [],
  run: (name, args) => {
    state.runs = state.runs || [];
    state.runs.push({ name, args });
  },
});

test("a launch is a request, never a confirmation", () => {
  const state = {};
  const made = flow.launchAgent(fakeHerdr(state), PLAN, "");
  assert.equal(made.state, "launch-requested");
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].name, "space.new");
  assert.equal(state.runs[0].args.folder, PLAN.path);
});

test("an agent in the batch's checkout is a confirmation", () => {
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: [{ space: "s1", tab: "t1", tab_name: PLAN.tab }],
  };
  const made = flow.launchAgent(fakeHerdr(state), PLAN, "");
  assert.equal(made.state, "agent-confirmed");
  assert.equal(state.runs, undefined, "no second launch");
});

test("two dialogs of the same batch start one agent", () => {
  const state = { spaces: [], agents: [] };
  const herdr = {
    spaces: () => state.spaces,
    agents: () => state.agents,
    run: (name, args) => {
      state.runs = state.runs || [];
      state.runs.push({ name, args });
      // Herdr registers the space right away.
      state.spaces.push({ id: "s1", folder: args.folder, machine: args.machine || null, tabs: [{ id: "t1", name: args.tab }] });
    },
  };
  const first = flow.launchAgent(herdr, PLAN, "");
  const second = flow.launchAgent(herdr, PLAN, "");
  assert.equal(first.state, "launch-requested");
  assert.equal(second.state, "launch-requested");
  assert.equal(state.runs.length, 1, "one launch for one batch");
});

test("a launch that nobody confirmed is unknown, and is not asked again", () => {
  const state = {};
  const made = flow.launchAgent(fakeHerdr(state), PLAN, "launch-requested");
  assert.equal(made.state, "launch-unknown");
  assert.equal(state.runs, undefined, "Herdr's state was asked first, and nothing was launched again");
});
