// The batch flow: what it does when the repository says one thing and the
// dialog says another. The git here is a fake one that says what the test
// needs it to say; the real git is checked in batch-git.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "findSpace", "inspectLaunch", "launchAgent", "launchRef", "batchRef", "LAUNCH", "STATE"]);

const PLAN = {
  repoTop: "/repo", commonDir: "/repo/.git", branch: "batch-2-aabbccdd", path: "/wt/batch-2-aabbccdd",
  base: "main", machine: "", tab: "#2 #5", argv: ["claude"], task: "task", id: "a".repeat(32),
};

// A git that says what the test needs it to say. The refs it keeps are the
// memory of the batch: what is written down is there until it is removed.
const fakeGit = (state = {}, over = {}) => ({
  worktrees: async () => ({ status: "ok", error: "", list: [] }),
  inspectCheckout: async () => ({ status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: PLAN.commonDir }),
  branchExists: async () => ({ status: "ok", exists: false, error: "" }),
  resolveRef: async (_cwd, ref) => ({ status: "ok", sha: String(ref).startsWith("refs/heads/") ? "sha-head" : "sha-main", error: "" }),
  readRef: async (_cwd, ref) => (state.refs?.has(ref)
    ? { status: "ok", sha: state.refs.get(ref), error: "" }
    : { status: "absent", sha: "", error: "" }),
  createRef: async (_cwd, ref, sha) => {
    state.refs = state.refs ?? new Map();
    if (state.refs.has(ref)) return { status: "taken", ref, error: "" };
    state.refs.set(ref, sha);
    return { status: "ok", ref, error: "" };
  },
  deleteRef: async (_cwd, ref) => { state.refs?.delete(ref); return { status: "ok", error: "" }; },
  isAncestor: async () => ({ status: "ok", yes: true, error: "" }),
  headSha: async () => ({ status: "ok", sha: "sha-main", error: "" }),
  addWorktree: async () => ({ status: "ok", error: "" }),
  ...over,
});

// The batch of a repository whose base is written down: the commit it was made from.
const withBase = (over = {}) => fakeGit({}, {
  readRef: async (_cwd, ref) => (ref === flow.batchRef(PLAN.id)
    ? { status: "ok", sha: "sha-main", error: "" }
    : { status: "absent", sha: "", error: "" }),
  ...over,
});

test("a worktree list that failed stops the flow", async () => {
  let added = false;
  const git = fakeGit({}, {
    worktrees: async () => ({ status: "error", error: "git broke", list: [] }),
    addWorktree: async () => { added = true; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "error");
  assert.match(made.error, /git broke/);
  assert.equal(added, false, "nothing was made on top of an unknown state");
});

test("a checkout of another repository is a conflict", async () => {
  const git = fakeGit({}, {
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: PLAN.branch, head: "abc" }] }),
    inspectCheckout: async () => ({ status: "ok", exists: true, top: PLAN.path, branch: PLAN.branch, common: "/other/.git" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /another repository/);
});

test("a checkout on another branch is a conflict", async () => {
  const git = fakeGit({}, {
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: PLAN.branch, head: "abc" }] }),
    inspectCheckout: async () => ({ status: "ok", exists: true, top: PLAN.path, branch: "main", common: PLAN.commonDir }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /not on it/);
});

test("a checkout that git could not look at is an error, not a conflict", async () => {
  const git = fakeGit({}, {
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: PLAN.branch, head: "abc" }] }),
    inspectCheckout: async () => ({ status: "error", exists: null, top: "", branch: "", common: "", error: "fatal: cannot change to '/wt': Permission denied" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "error");
  assert.match(made.error, /Permission denied/);
});

test("a branch of another base is a conflict, the base does not change silently", async () => {
  const git = withBase({ isAncestor: async () => ({ status: "ok", yes: false, error: "" }) });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /was rewritten/);
});

test("a branch whose origin is not known is refused", async () => {
  const git = fakeGit({}, { branchExists: async () => ({ status: "ok", exists: true, error: "" }) });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /nothing says what it was made from/);
});

test("a branch that was rewritten without the base is refused", async () => {
  const git = withBase({
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    isAncestor: async (_cwd, older, newer) => (older === newer
      ? { status: "ok", yes: true, error: "" }
      : { status: "ok", yes: false, error: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /was rewritten/);
});

test("a branch from the same base continues the batch", async () => {
  let added = null;
  const git = withBase({
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    addWorktree: async (_cwd, opts) => { added = opts; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.equal(added.base, null, "the branch keeps its own base");
});

test("a new branch is made from the commit that was checked", async () => {
  let added = null;
  const git = fakeGit({}, {
    addWorktree: async (_cwd, opts) => { added = opts; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.equal(added.base, "sha-main", "the commit is checked, not the name of the ref");
});

test("the base is written down before the branch is made", async () => {
  const order = [];
  const git = fakeGit({}, {
    createRef: async (_cwd, ref, sha) => { order.push("base"); return { status: "ok", ref, error: "" }; },
    addWorktree: async () => { order.push("branch"); return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.deepEqual(order, ["base", "branch"], "an interrupted run leaves a batch that can be continued");
});

test("the base of a batch is written down once, and the ref carries the version", async () => {
  const state = { refs: new Map() };
  const git = fakeGit(state);
  await flow.resolveWorktree(git, PLAN);
  const ref = flow.batchRef(PLAN.id);
  assert.equal(ref, "refs/herdr/batches/v1/" + PLAN.id);
  assert.equal(state.refs.get(ref), "sha-main", "the commit the batch was made from");
});

test("a batch whose base was written down before it was interrupted continues from it", async () => {
  let added = null;
  const git = fakeGit({}, {
    // The base is written down, and the base ref has moved since.
    readRef: async (_cwd, ref) => (ref === flow.batchRef(PLAN.id)
      ? { status: "ok", sha: "sha-old", error: "" }
      : { status: "absent", sha: "", error: "" }),
    resolveRef: async () => ({ status: "ok", sha: "sha-main", error: "" }),
    isAncestor: async () => ({ status: "ok", yes: true, error: "" }),
    headSha: async () => ({ status: "ok", sha: "sha-old", error: "" }),
    addWorktree: async (_cwd, opts) => { added = opts; return { status: "ok", error: "" }; },
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
  assert.equal(added.base, "sha-old", "the batch continues from the commit it was made from");
});

test("two dialogs of the same batch write the base down once", async () => {
  const state = { refs: new Map() };
  const git = fakeGit(state);
  const first = await flow.resolveWorktree(git, PLAN);
  const second = await flow.resolveWorktree(git, PLAN);
  assert.equal(first.status, "ok", first.error);
  assert.equal(second.status, "ok", second.error);
  assert.equal(state.refs.size, 1, "one base for one batch");
});

test("the checkout that was made is checked: its path, its repository and its commit", async () => {
  const git = fakeGit({}, {
    inspectCheckout: async () => ({ status: "ok", exists: true, top: "/elsewhere", branch: PLAN.branch, common: PLAN.commonDir }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "error");
  assert.match(made.error, /the checkout there is \/elsewhere/);
});

test("a path that holds another checkout of this repository is a conflict", async () => {
  const git = fakeGit({}, {
    worktrees: async () => ({ status: "ok", error: "", list: [{ path: PLAN.path, branch: "other", head: "abc" }] }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /another checkout/);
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

test("a launch is a request, never a confirmation", async () => {
  const state = {};
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeGit(state));
  assert.equal(made.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.runs.length, 1);
  assert.equal(state.runs[0].name, "space.new");
  assert.equal(state.runs[0].args.folder, PLAN.path);
});

test("an agent in the batch's checkout is a confirmation", async () => {
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: [{ space: "s1", tab: "t1", tab_name: PLAN.tab }],
  };
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeGit(state));
  assert.equal(made.state, flow.LAUNCH.CONFIRMED);
  assert.equal(state.runs, undefined, "no second launch");
});

test("an agent of another tab is not the agent of this batch", () => {
  // The space is there, and an agent works in it, but not in the batch's tab:
  // the batch's agent is not started yet, and nothing is confirmed.
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t9", name: "other" }] }],
    agents: () => [{ space: "s1", tab: "t9", tab_name: "other" }],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, flow.LAUNCH.REQUESTED);
  assert.equal(seen.agent, null, "another tab's agent is not this batch's agent");
});

test("two dialogs of the same batch start one agent", async () => {
  const state = { spaces: [], agents: [] };
  const git = fakeGit(state);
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
  const first = await flow.launchAgent(herdr, PLAN, git);
  const second = await flow.launchAgent(herdr, PLAN, git);
  assert.equal(first.state, flow.LAUNCH.REQUESTED);
  assert.equal(second.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.runs.length, 1, "one launch for one batch");
});

test("a second dialog does not launch again while Herdr has not shown the space", async () => {
  const state = { spaces: [], agents: [] };
  const git = fakeGit(state);
  const herdr = {
    spaces: () => state.spaces,
    agents: () => state.agents,
    run: (name, args) => { state.runs = state.runs || []; state.runs.push({ name, args }); },
  };
  const first = await flow.launchAgent(herdr, PLAN, git);
  const second = await flow.launchAgent(herdr, PLAN, git);
  assert.equal(first.state, flow.LAUNCH.REQUESTED);
  assert.equal(second.state, flow.LAUNCH.UNKNOWN, "nothing shows the launch, so nobody can say what it became");
  assert.equal(state.runs.length, 1, "one launch for one batch");
});

test("a space without its tab is a launch that did not finish", () => {
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: () => [],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, flow.LAUNCH.REQUESTED);
});

test("a space of the checkout without its tab stops a second launch", async () => {
  // Herdr may have made the space and not its tab yet. That is a launch that is
  // on its way: it is not the absence of one, and nothing is started again.
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: [],
  };
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeGit(state));
  assert.equal(made.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.runs, undefined, "no second launch");
});

test("a launch that nobody confirmed is unknown, and is not asked again", async () => {
  const state = {};
  const git = fakeGit(state);
  await flow.launchAgent(fakeHerdr(state), PLAN, git);
  const again = await flow.launchAgent(fakeHerdr(state), PLAN, git);
  assert.equal(again.state, flow.LAUNCH.UNKNOWN);
  assert.equal(state.runs.length, 1, "Herdr's state was asked first, and nothing was launched again");
});

test("a launch Herdr refused is asked for again", async () => {
  const state = {};
  const git = fakeGit(state);
  const broken = { spaces: () => [], agents: () => [], run: () => { throw new Error("no such machine"); } };
  const first = await flow.launchAgent(broken, PLAN, git);
  assert.equal(first.state, flow.LAUNCH.FAILED);
  assert.equal(state.refs.size, 0, "the claim is given back: nothing was started");
  const herdr = { spaces: () => [], agents: () => [], run: (name, args) => { state.runs = state.runs || []; state.runs.push({ name, args }); } };
  const second = await flow.launchAgent(herdr, PLAN, git);
  assert.equal(second.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.runs.length, 1);
});

test("a launch that is answered later keeps the claim: nothing proves that it failed", async () => {
  const state = {};
  const git = fakeGit(state);
  const herdr = {
    spaces: () => [], agents: () => [],
    run: () => Promise.reject(new Error("too late")),
  };
  const made = await flow.launchAgent(herdr, PLAN, git);
  assert.equal(made.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.refs.size, 1, "the claim stays: a refusal after the fact is not a proof");
});
