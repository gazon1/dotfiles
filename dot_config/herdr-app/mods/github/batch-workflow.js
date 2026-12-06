// The batch flow: one checkout and one agent for a set of issues. The git
// operations, the GitHub lookup and the Herdr calls come in as arguments, so a
// plain node run can check the steps (workflow.test.mjs). No Herdr imports.
//
// The states of a batch, as far as they are known:
//   worktree-ready    the checkout is there
//   launch-requested  the launch was asked for; Herdr has not confirmed it
//   agent-confirmed   Herdr shows an agent working in this checkout
//   launch-failed     the launch could not be asked for
//   launch-unknown    the launch was asked for and nobody confirmed it

export const LAUNCH = {
  READY: "worktree-ready",
  REQUESTED: "launch-requested",
  CONFIRMED: "agent-confirmed",
  FAILED: "launch-failed",
  UNKNOWN: "launch-unknown",
};

// The checkout of a batch: created, reused, or refused. A refusal is a conflict
// and stops the flow; it is never a reason to go on.
export const resolveWorktree = async (git, plan) => {
  const listed = await git.worktrees(plan.repoTop);
  if (listed.status !== "ok") {
    return { status: "error", error: "Could not read the worktrees: " + listed.error };
  }
  // A checkout of this branch is this batch's checkout, wherever it stands.
  const held = listed.list.find((w) => w.branch === plan.branch);
  if (held) {
    const check = await git.inspectCheckout(held.path);
    if (check.status !== "ok") return { status: "error", error: check.error };
    if (!check.exists || check.branch !== plan.branch) {
      return { status: "conflict", error: plan.branch + " is checked out at " + held.path + ", but that checkout is not on it." };
    }
    if (plan.commonDir && check.common !== plan.commonDir) {
      return { status: "conflict", error: held.path + " belongs to another repository." };
    }
    if (held.path !== plan.path) {
      return { status: "conflict", error: "the checkout of " + plan.branch + " is at " + held.path + ", not " + plan.path + "." };
    }
    return { status: "ok", path: held.path, reused: true };
  }
  // The path may hold something else entirely: another repository's checkout, or
  // another branch of this one. Neither is this batch's checkout.
  const at = await git.inspectCheckout(plan.path);
  if (at.status !== "ok") return { status: "error", error: at.error };
  if (at.exists) {
    if (!at.common) return { status: "conflict", error: plan.path + " is taken and is not a checkout." };
    if (plan.commonDir && at.common !== plan.commonDir) {
      return { status: "conflict", error: plan.path + " holds a checkout of another repository." };
    }
    return { status: "conflict", error: plan.path + " holds another checkout of this repository, not this batch's." };
  }
  const exists = await git.branchExists(plan.repoTop, plan.branch);
  if (exists.status !== "ok") return { status: "error", error: exists.error };
  if (exists.exists) {
    // An existing branch continues this batch: its base must not change silently.
    const origin = await git.branchOrigin(plan.repoTop, plan.branch);
    if (origin.status !== "ok") return { status: "error", error: origin.error };
    if (!(await sameBase(git, plan.repoTop, origin.base, plan.base))) {
      return {
        status: "conflict",
        error: plan.branch + " already exists" + (origin.base ? " from " + origin.base : "") +
          ", so it does not continue from " + plan.base + ".",
      };
    }
    const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: null, timeout: plan.timeout });
    if (made.status !== "ok") return { status: "error", error: made.error };
    return { status: "ok", path: plan.path, reused: false };
  }
  const base = await git.resolveRef(plan.repoTop, plan.base);
  if (base.status === "absent") {
    return { status: "error", error: plan.base + " is not a commit here. Run git fetch, then pick another ref." };
  }
  if (base.status !== "ok") return { status: "error", error: base.error };
  const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: plan.base, timeout: plan.timeout });
  if (made.status !== "ok") return { status: "error", error: made.error };
  const check = await git.inspectCheckout(plan.path);
  if (check.status !== "ok") return { status: "error", error: check.error };
  if (!check.exists || check.branch !== plan.branch) {
    return { status: "error", error: "git made " + plan.path + ", but it is not on " + plan.branch + "." };
  }
  return { status: "ok", path: plan.path, reused: false };
};

// Two base refs are the same when git says so, not when they are spelled alike.
const sameBase = async (git, cwd, origin, base) => {
  if (!origin || !base) return false;
  if (origin === base) return true;
  const one = await git.resolveRef(cwd, origin);
  const other = await git.resolveRef(cwd, base);
  if (one.status !== "ok" || other.status !== "ok") return false;
  return one.sha === other.sha;
};

// The space of this batch, if Herdr has one: it is the one whose folder is the
// batch's checkout, on the batch's machine.
export const findSpace = (herdr, plan) => {
  const spaces = herdr.spaces() || [];
  return spaces.find((s) => (s.folder || "") === plan.path && (s.machine || "") === (plan.machine || "")) || null;
};

// What Herdr shows about this batch right now: an agent working in its checkout,
// a launch on its way (the space and its tab are there, the agent is not), or
// nothing at all.
export const inspectLaunch = (herdr, plan) => {
  const space = findSpace(herdr, plan);
  if (!space) return { state: "", agent: null, space: null };
  const tab = (space.tabs || []).find((t) => t.name === plan.tab) || null;
  const agents = herdr.agents() || [];
  const agent = agents.find((a) => a.space === space.id && (!tab || a.tab === tab.id || a.tab_name === plan.tab)) || null;
  if (agent) return { state: LAUNCH.CONFIRMED, agent, space };
  if (tab) return { state: LAUNCH.REQUESTED, agent: null, space };
  return { state: "", agent: null, space };
};

// Start the agent of this batch, at most once. run() is fire-and-forget: a launch
// that was asked for is a request, never a confirmation.
export const launchAgent = (herdr, plan, previous) => {
  const seen = inspectLaunch(herdr, plan);
  if (seen.state === LAUNCH.CONFIRMED) return { state: LAUNCH.CONFIRMED, agent: seen.agent, error: "" };
  if (seen.state === LAUNCH.REQUESTED) return { state: LAUNCH.REQUESTED, agent: null, error: "" };
  if (previous === LAUNCH.REQUESTED) return { state: LAUNCH.UNKNOWN, agent: null, error: "" };
  try {
    herdr.run("space.new", { folder: plan.path, machine: plan.machine || "", tab: plan.tab, argv: plan.argv, task: plan.task });
  } catch (e) {
    return { state: LAUNCH.FAILED, agent: null, error: String(e && e.message ? e.message : e) };
  }
  return { state: LAUNCH.REQUESTED, agent: null, error: "" };
};
