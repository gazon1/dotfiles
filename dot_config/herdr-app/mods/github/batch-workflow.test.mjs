// The batch flow: what it does when the repository says one thing and the
// dialog says another. The git here is a fake one that says what the test
// needs it to say; the real git is checked in batch-git.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL("./" + name, import.meta.url);
const flow = functionsFrom(source("batch-workflow.js"), {}, ["resolveWorktree", "findSpace", "inspectLaunch", "launchAgent", "releaseClaim", "launchRef", "batchRef", "batchPrefix", "LAUNCH", "STATE"]);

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
  refsUnder: async (_cwd, prefix) => ({
    status: "ok", error: "",
    refs: [...(state.refs ?? new Map())].filter(([ref]) => ref.startsWith(prefix)).map(([ref, sha]) => ({ ref, sha })),
  }),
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
const withBase = (over = {}) => fakeGit({ refs: new Map([[flow.batchRef(PLAN.id, "main"), "sha-main"]]) }, over);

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
  const ref = flow.batchRef(PLAN.id, "main");
  assert.equal(ref, "refs/herdr/batches/v1/" + PLAN.id + "/main");
  assert.equal(state.refs.get(ref), "sha-main", "the commit the batch was made from");
});

test("the name of the base is part of what the batch remembers", async () => {
  const state = { refs: new Map() };
  const git = fakeGit(state);
  await flow.resolveWorktree(git, PLAN);
  assert.ok(state.refs.has(flow.batchRef(PLAN.id, "main")), "the base is in the name of the ref");
  assert.equal(flow.batchRef(PLAN.id, "origin/main"), flow.batchPrefix(PLAN.id) + "origin%2Fmain");
});

test("a batch that was made from another base is a conflict", async () => {
  // The base was main, and the person picked develop: develop holds the commit
  // of main, so the history still fits, but the base is not the one of the batch.
  const git = fakeGit({ refs: new Map([[flow.batchRef(PLAN.id, "develop"), "sha-main"]]) }, {
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    resolveRef: async () => ({ status: "ok", sha: "sha-main", error: "" }),
    isAncestor: async () => ({ status: "ok", yes: true, error: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "conflict");
  assert.match(made.error, /made from develop, not from main/);
});

test("a base that only moved forward continues the batch", async () => {
  const git = withBase({
    branchExists: async () => ({ status: "ok", exists: true, error: "" }),
    resolveRef: async () => ({ status: "ok", sha: "sha-newer", error: "" }),
    isAncestor: async () => ({ status: "ok", yes: true, error: "" }),
    addWorktree: async () => ({ status: "ok", error: "" }),
  });
  const made = await flow.resolveWorktree(git, PLAN);
  assert.equal(made.status, "ok", made.error);
});

test("a batch whose base was written down before it was interrupted continues from it", async () => {
  let added = null;
  const git = fakeGit({}, {
    // The base is written down, and the base ref has moved since.
    refsUnder: async () => ({ status: "ok", error: "", refs: [{ ref: flow.batchRef(PLAN.id, "main"), sha: "sha-old" }] }),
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
  assert.equal(seen.state, "", "a space without the batch's tab says nothing about the launch");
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
  assert.equal(second.state, flow.LAUNCH.UNKNOWN, "the tab is there and no agent is in it: nobody can say what it became");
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

test("the batch's tab without an agent is unknown, not a launch on its way", () => {
  // Herdr made the space and the tab, but no agent is in the tab. The agent may
  // still be starting, or it may have failed: nobody can say which, and the
  // batch must not ask for a second one.
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: () => [],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, flow.LAUNCH.UNKNOWN);
  assert.equal(seen.agent, null);
});

test("an agent of another tab with the same name is not the agent of this batch", () => {
  // The name of a tab is not an identity: somebody else's tab may be named the
  // same. Only the id of the tab says whose agent it is.
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: () => [{ space: "s1", tab: "t9", tab_name: PLAN.tab }],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, flow.LAUNCH.UNKNOWN, "an agent of another tab is not this batch's agent");
  assert.equal(seen.agent, null);
});

test("a space without the batch's tab says nothing about the launch", () => {
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: () => [],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, "");
});

test("a space of the checkout without the batch's tab does not stop a launch", async () => {
  // Somebody opened a space of their own in the checkout. It is not the
  // batch's space, and it must not keep the batch's agent from being started.
  const state = {
    spaces: [{ id: "s1", folder: PLAN.path, machine: null, tabs: [] }],
    agents: [],
  };
  const made = await flow.launchAgent(fakeHerdr(state), PLAN, fakeGit(state));
  assert.equal(made.state, flow.LAUNCH.REQUESTED);
  assert.equal(state.runs.length, 1, "the batch's own space is asked for");
});

test("two spaces of the same folder: the one with the batch's tab is the batch's", () => {
  const herdr = {
    spaces: () => [
      { id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t9", name: "other" }] },
      { id: "s2", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] },
    ],
    agents: () => [{ space: "s2", tab: "t1", tab_name: PLAN.tab }],
  };
  const seen = flow.inspectLaunch(herdr, PLAN);
  assert.equal(seen.state, flow.LAUNCH.CONFIRMED);
  assert.equal(seen.space.id, "s2");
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
  assert.equal(made.state, flow.LAUNCH.UNKNOWN, "a refusal after the fact is not a request any more");
  assert.equal(state.refs.size, 1, "the claim stays: a refusal after the fact is not a proof");
});

test("two dialogs that ask at the same time start one agent", async () => {
  // Herdr shows nothing yet: both dialogs read an empty list and both try to
  // make the claim. Git makes it once, and only the one that made it asks.
  const state = { spaces: [], agents: [], runs: [] };
  const git = fakeGit(state);
  const herdr = {
    spaces: () => state.spaces,
    agents: () => state.agents,
    run: (name, args) => { state.runs.push({ name, args }); },
  };
  const [one, two] = await Promise.all([flow.launchAgent(herdr, PLAN, git), flow.launchAgent(herdr, PLAN, git)]);
  assert.equal(state.runs.length, 1, "one launch for one batch");
  assert.ok([one.state, two.state].includes(flow.LAUNCH.REQUESTED), "the one that made the claim asked");
  assert.ok([one.state, two.state].includes(flow.LAUNCH.UNKNOWN), "the other one found the claim");
});

test("a claim that was changed is not given back", async () => {
  // The claim is there, but it holds something else than what was put there:
  // somebody changed it, and it is not ours to remove.
  const state = { refs: new Map([[flow.launchRef(PLAN.id), "sha-somebody-else"]]) };
  const git = fakeGit(state, {
    deleteRef: async (_cwd, ref, sha) => {
      if (state.refs.get(ref) !== sha) return { status: "taken", error: "the ref holds something else now" };
      state.refs.delete(ref);
      return { status: "ok", error: "" };
    },
  });
  const herdr = { spaces: () => [], agents: () => [], run: () => { throw new Error("no such machine"); } };
  const made = await flow.launchAgent(herdr, PLAN, git);
  assert.equal(made.state, flow.LAUNCH.UNKNOWN, "a claim that is not ours stays, and the launch is not asked for");
  assert.equal(state.refs.get(flow.launchRef(PLAN.id)), "sha-somebody-else");
});

test("the claim stays while Herdr has the tab of the batch and no agent in it", async () => {
  // Herdr took the request and made the tab, but the agent is not registered
  // yet. The agent may still be starting: the claim is what keeps a second one
  // from being started, and it must not go away on a snapshot of Herdr.
  const state = { refs: new Map([[flow.launchRef(PLAN.id), "sha-claim"]]) };
  const git = fakeGit(state);
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: () => [],
  };
  const given = await flow.releaseClaim(herdr, git, PLAN);
  assert.equal(given.status, "refused");
  assert.match(given.error, /may still be starting/);
  assert.equal(state.refs.get(flow.launchRef(PLAN.id)), "sha-claim", "the claim stays");
});

test("the claim stays while an agent is working in the batch's tab", async () => {
  const state = { refs: new Map([[flow.launchRef(PLAN.id), "sha-claim"]]) };
  const git = fakeGit(state);
  const herdr = {
    spaces: () => [{ id: "s1", folder: PLAN.path, machine: null, tabs: [{ id: "t1", name: PLAN.tab }] }],
    agents: () => [{ space: "s1", tab: "t1", tab_name: PLAN.tab }],
  };
  const given = await flow.releaseClaim(herdr, git, PLAN);
  assert.equal(given.status, "refused");
  assert.equal(state.refs.get(flow.launchRef(PLAN.id)), "sha-claim", "the claim stays");
});

test("the claim is given back when Herdr shows nothing of the batch", async () => {
  const state = { refs: new Map([[flow.launchRef(PLAN.id), "sha-claim"]]) };
  const git = fakeGit(state, {
    deleteRef: async (_cwd, ref, sha) => {
      if (state.refs.get(ref) !== sha) return { status: "taken", error: "the ref holds something else now" };
      state.refs.delete(ref);
      return { status: "ok", error: "" };
    },
  });
  const herdr = { spaces: () => [], agents: () => [] };
  const given = await flow.releaseClaim(herdr, git, PLAN);
  assert.equal(given.status, "ok", given.error);
  assert.equal(state.refs.has(flow.launchRef(PLAN.id)), false, "the claim is gone");
});
