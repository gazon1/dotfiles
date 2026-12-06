import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "findSpace", "inspectLaunch", "launchAgent", "LAUNCH"]);

const PLAN = {
  repoTop: "/repo", commonDir: "/repo/.git", branch: "batch-2-5", path: "/wt/batch-2-5",
  base: "main", machine: "", tab: "#2 #5", argv: ["claude"], task: "task", id: "abc123456789",
};

// A git that says what the test needs it to say.
const fakeGit = (over = {}) => ({
  worktrees: async () => ({ status: "ok", error: "", list: [] }),
  inspectCheckout: async () => ({ status: "ok", exists: false, top: "", branch: "", common: "" }),
  branchExists: async () => ({ status: "ok", exists: false, error: "" }),
  resolveRef: async () => ({ status: "ok", sha: "sha-main", error: "" }),
  readConfig: async () => ({ status: "absent", value: "", error: "" }),
  writeConfig: async () => ({ status: "ok", error: "" }),
  isAncestor: async () => ({ status: "ok", yes: true, error: "" }),
  headSha: async () => ({ status: "ok", sha: "sha-main", error: "" }),
  addWorktree: async () => ({ status: "ok", error: "" }),
  ...over,
});

// The git of a batch whose branch is already there, with the base it was made from.
const withBase = (over = {}) => fakeGit({
  branchExists: async () => ({ status: "ok", exists: true, error: "" }),
  readConfig: async (_cwd, key) => (key.endsWith("-sha")
    ? { status: "ok", value: "sha-main", error: "" }
    : { status: "ok", value: "main", error: "" }),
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

test("a branch of another base is a conflict, the base does not change silently", async () => {
  const git = withBase({
    readConfig: async (_cwd, key) => (key.endsWith("-sha")
      ? { status: "ok", value: "sha-other", error: "" }
      : { status: "ok", value: "other", error: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /was made from/);
});

test("a branch whose origin is not known is refused", async () => {
  const git = fakeGit({ branchExists: async () => ({ status: "ok", exists: true, error: "" }) });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /nothing says what it was made from/);
});

test("a base that was rewritten is refused", async () => {
  const git = withBase({ isAncestor: async () => ({ status: "ok", yes: false, error: "" }) });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /rewritten/);
});

test("a branch from the same base continues the batch", async () => {
  let added = null;
  let there = false;
  const git = withBase({
    addWorktree: async (_cwd, opts) => { added = opts; there = true; return { status: "ok", error: "" }; },
    inspectCheckout: async () => (there
      ? { status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: PLAN.commonDir }
      : { status: "ok", exists: false, top: "", branch: "", common: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.equal(added.base, null, "the branch keeps its own base");
});

test("a new branch is made from the commit that was checked", async () => {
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
  assert.equal(made.status, "ok", made.error);
  assert.equal(added.base, "sha-main", "the commit is checked, not the name of the ref");
});

test("the checkout that was made is checked: its path, its repository and its commit", async () => {
  let there = false;
  const git = fakeGit({
    addWorktree: async () => { there = true; return { status: "ok", error: "" }; },
    inspectCheckout: async () => (there
      ? { status: "ok", exists: true, top: "/elsewhere", branch: PLAN.branch, common: PLAN.commonDir }
      : { status: "ok", exists: false, top: "", branch: "", common: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "error");
  assert.match(made.error, /the checkout there is \/elsewhere/);
});

test("the base of a new branch is remembered in the repository", async () => {
  const written = [];
  let there = false;
  const git = fakeGit({
    addWorktree: async () => { there = true; return { status: "ok", error: "" }; },
    inspectCheckout: async () => (there
      ? { status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: PLAN.commonDir }
      : { status: "ok", exists: false, top: "", branch: "", common: "" }),
    writeConfig: async (_cwd, key, value) => { written.push([key, value]); return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.deepEqual(written, [["batch." + PLAN.id + ".base", "main"], ["batch." + PLAN.id + ".base-sha", "sha-main"]]);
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

// The claim on the launch: git keeps it, so the second dialog does not ask again.
const fakeExec = (state = {}) => async (command, args) => {
  if (args[0] === "update-ref") {
    if (args[1] === "-d") { state.taken = false; return { code: 0, stdout: "", stderr: "" }; }
    if (state.taken) return { code: 128, stdout: "", stderr: "fatal: reference already exists" };
    state.taken = true;
    return { code: 0, stdout: "", stderr: "" };
  }
  return { code: 0, stdout: "sha-main", stderr: "" };
};

test("a launch is a request, never a confirmation", async () => {
  const state = {};
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeExec());
  assert.equal(made.state, "launch-requested");
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].name, "space.new");
  assert.equal(state.runs[0].args.folder, PLAN.path);
});

test("an agent in the batch's checkout is a confirmation", async () => {
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: [{ space: "s1", tab: "t1", tab_name: PLAN.tab }],
  };
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeExec());
  assert.equal(made.state, "agent-confirmed");
  assert.equal(state.runs, undefined, "no second launch");
});

test("two dialogs of the same batch start one agent", async () => {
  const state = { spaces: [], agents: [] };
  const exec = fakeExec();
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
  const first = await flow.launchAgent(herdr, PLAN, exec);
  const second = await flow.launchAgent(herdr, PLAN, exec);
  assert.equal(first.state, "launch-requested");
  assert.equal(second.state, "launch-requested");
  assert.equal(state.runs.length, 1, "one launch for one batch");
});

test("a second dialog does not launch again while Herdr has not shown the space", async () => {
  const state = { spaces: [], agents: [] };
  const exec = fakeExec();
  const herdr = {
    spaces: () => state.spaces,
    agents: () => state.agents,
    run: (name, args) => { state.runs = state.runs || []; state.runs.push({ name, args }); },
  };
  const first = await flow.launchAgent(herdr, PLAN, exec);
  const second = await flow.launchAgent(herdr, PLAN, exec);
  assert.equal(first.state, "launch-requested");
  assert.equal(second.state, "launch-unknown", "nothing shows the launch, so nobody can say what it became");
  assert.equal(state.runs.length, 1, "one launch for one batch");
});

test("a space without its tab is a launch that did not finish", () => {
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: () => [],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, "launch-requested");
});

test("a space that is not this batch's launch does not stop the launch", async () => {
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: [],
  };
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeExec());
  assert.equal(made.state, "launch-requested");
  assert.equal(state.runs.length, 1, "the batch's own agent is still started");
});

test("a launch that nobody confirmed is unknown, and is not asked again", async () => {
  const state = {};
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeExec({ taken: true }));
  assert.equal(made.state, "launch-unknown");
  assert.equal(state.runs, undefined, "Herdr's state was asked first, and nothing was launched again");
});
