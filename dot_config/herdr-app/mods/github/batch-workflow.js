// The batch flow: one checkout and one agent for a set of issues. The git
// operations come in as an argument, so a plain node run can check the steps
// (batch-workflow.test.mjs). No Herdr imports.
//
// The states of a batch, and what may be done in each of them:
//   identity-established  the repository and the issues of the batch are known
//   base-reserved         the commit the batch is made from is written down
//   branch-created        the branch of the batch is there
//   worktree-ready        the checkout of the batch is there
//   launch-claimed        one dialog has the right to ask Herdr for the agent
//   launch-requested      Herdr was asked; it has not confirmed
//   agent-confirmed       an agent is working in the checkout
//   launch-failed         Herdr refused the launch, and nothing was started
//   launch-unknown        the launch was asked for and nobody confirmed it
//   conflict              what is there is not what this batch needs; a person decides
//
// Every state is kept in the repository itself, so an operation that was
// interrupted can be repeated: the base is written down before the branch is
// made, the claim on the launch is made before Herdr is asked.
//
// The claim on the launch lives in one clone of the repository: two clones of
// the same repository do not see each other's refs, so what is promised here is
// one agent for one checkout of one clone - not one agent in the world. Herdr
// hands out no id for a request, and nothing here can be made to answer at the
// same moment as Herdr, so exactly-once is not promised.

export const STATE = {
  IDENTITY: "identity-established",
  BASE_RESERVED: "base-reserved",
  BRANCH_CREATED: "branch-created",
  WORKTREE_READY: "worktree-ready",
  LAUNCH_CLAIMED: "launch-claimed",
  LAUNCH_REQUESTED: "launch-requested",
  AGENT_CONFIRMED: "agent-confirmed",
  LAUNCH_FAILED: "launch-failed",
  LAUNCH_UNKNOWN: "launch-unknown",
  CONFLICT: "conflict",
};

// The states of the launch, as the dialog shows them.
export const LAUNCH = {
  READY: STATE.WORKTREE_READY,
  REQUESTED: STATE.LAUNCH_REQUESTED,
  CONFIRMED: STATE.AGENT_CONFIRMED,
  FAILED: STATE.LAUNCH_FAILED,
  UNKNOWN: STATE.LAUNCH_UNKNOWN,
};

// What a batch keeps in the repository: the commit it was made from, and the name
// of the ref it was made from. The name of the ref carries the version of the
// record, the digest of the batch's whole identity, and the name of the base -
// so a ref of another batch is not this batch's memory, and a batch that was
// made from another base says so instead of going on with it.
export const batchRef = (id, base) => batchPrefix(id) + encodeBase(base);

// The refs of one batch: everything under this prefix is the memory of it.
export const batchPrefix = (id) => "refs/herdr/batches/v1/" + id + "/";

// The name of the base ref, as it can be part of a ref name: everything git
// does not allow in a name is written as %XX, and nothing is lost.
const encodeBase = (base) => String(base ?? "").trim().split("").map((ch) => {
  if (/[A-Za-z0-9_-]/.test(ch)) return ch;
  return "%" + ch.codePointAt(0).toString(16).toUpperCase().padStart(2, "0");
}).join("");

// The name of the base ref, as it was written.
const decodeBase = (text) => String(text || "").replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

// The claim on the launch: one ref per batch, made once. Two dialogs that ask
// at the same time: only the one that made the ref asks Herdr.
export const launchRef = (id) => "refs/herdr/batch-launch/" + id;

// The checkout of a batch: created, reused, or refused. A refusal is a conflict
// and stops the flow; it is never a reason to go on.
//
// The flow may be run again at any time: it reads what is there and continues
// from it. A race with another dialog is not an error, it is one more turn.
export const resolveWorktree = async (git, plan) => {
  for (let turn = 0; turn < 3; turn++) {
    const out = await resolveOnce(git, plan);
    if (out.status !== "retry") return out;
  }
  return { status: "error", error: "The state of the batch kept changing. Try again." };
};

const resolveOnce = async (git, plan) => {
  const listed = await git.worktrees(plan.repoTop);
  if (listed.status !== "ok") {
    return { status: "error", error: "Could not read the worktrees: " + listed.error };
  }
  // The commit the batch was made from, and the base it was made from: the only
  // proof of where it came from. There is one ref for one base: two bases for
  // one batch mean that two dialogs chose differently, and a person decides.
  const written = await git.refsUnder(plan.repoTop, batchPrefix(plan.id));
  if (written.status !== "ok") return { status: "error", error: written.error };
  let meta = { status: "absent", sha: "", base: "", error: "" };
  if (written.refs.length > 1) {
    return { status: "conflict", error: "the batch has " + written.refs.length + " bases written down: " + written.refs.map((r) => decodeBase(r.ref.slice(batchPrefix(plan.id).length))).join(", ") + ". A person decides which one it is." };
  }
  if (written.refs.length === 1) {
    const one = written.refs[0];
    meta = { status: "ok", sha: one.sha, base: decodeBase(one.ref.slice(batchPrefix(plan.id).length)), error: "" };
  }
  const branch = await git.branchExists(plan.repoTop, plan.branch);
  if (branch.status !== "ok") return { status: "error", error: branch.error };

  const held = listed.list.find((w) => w.branch === plan.branch);
  if (held) {
    // The checkout of this batch is there. It is reused, but only when it is
    // still this batch's: this repository, this path, this branch, and a branch
    // that still holds the commit it was made from.
    const check = await git.inspectCheckout(held.path);
    if (check.status !== "ok") return { status: "error", error: check.error };
    if (check.branch !== plan.branch) {
      return { status: "conflict", error: plan.branch + " is checked out at " + held.path + ", but that checkout is not on it." };
    }
    if (plan.commonDir && check.common !== plan.commonDir) {
      return { status: "conflict", error: held.path + " belongs to another repository." };
    }
    if (held.path !== plan.path) {
      return { status: "conflict", error: "the checkout of " + plan.branch + " is at " + held.path + ", not " + plan.path + "." };
    }
    const head = await git.resolveRef(plan.repoTop, "refs/heads/" + plan.branch);
    if (head.status !== "ok") return { status: "error", error: head.error };
    const base = await knownBase(git, plan, meta, head.sha);
    if (base.status !== "ok") return base;
    const made = await validate(git, plan);
    if (made.status !== "ok") return made;
    return { status: "ok", state: STATE.WORKTREE_READY, path: held.path, reused: true, baseSha: meta.sha };
  }

  if (branch.exists) {
    // The branch is there and the checkout is not: the branch continues the
    // batch, and only the checkout is missing.
    const head = await git.resolveRef(plan.repoTop, "refs/heads/" + plan.branch);
    if (head.status !== "ok") return { status: "error", error: head.error };
    const base = await knownBase(git, plan, meta, head.sha);
    if (base.status !== "ok") return base;
    const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: null, timeout: plan.timeout });
    if (made.status !== "ok") return { status: "error", error: made.error };
    const check = await validate(git, plan);
    if (check.status !== "ok") return check;
    return { status: "ok", state: STATE.WORKTREE_READY, path: plan.path, reused: false, baseSha: meta.sha };
  }

  // The path may hold another checkout of this repository: that is not this
  // batch's checkout.
  const at = listed.list.find((w) => w.path === plan.path);
  if (at) {
    return { status: "conflict", error: plan.path + " holds another checkout of this repository, not this batch's." };
  }

  // The base of the batch: the commit it is made from. It is written down
  // before the branch is made, so that an interrupted run can be repeated.
  let base = meta;
  if (base.status === "absent") {
    const now = await git.resolveRef(plan.repoTop, plan.base);
    if (now.status === "absent") {
      return { status: "error", error: plan.base + " is not a commit here. Run git fetch, then pick another ref." };
    }
    if (now.status !== "ok") return { status: "error", error: now.error };
    // Git compares and swaps: two dialogs cannot both write the base down.
    const reserved = await git.createRef(plan.repoTop, batchRef(plan.id, plan.base), now.sha);
    if (reserved.status === "error") return { status: "error", error: reserved.error };
    if (reserved.status === "taken") return { status: "retry" };
    base = { status: "ok", sha: now.sha, base: plan.base, error: "" };
  }
  // The base may have moved forward, but the commit of the batch is the one
  // that was written down.
  const known = await knownBase(git, plan, base, base.sha);
  if (known.status !== "ok") return known;

  const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: base.sha, timeout: plan.timeout });
  if (made.status !== "ok") {
    // Another dialog may have made the same branch at the same time: then the
    // branch is there and only the checkout is missing.
    const again = await git.branchExists(plan.repoTop, plan.branch);
    if (again.status === "ok" && again.exists) return { status: "retry" };
    return { status: "error", error: made.error };
  }
  const check = await validate(git, plan, base.sha);
  if (check.status !== "ok") return check;
  return { status: "ok", state: STATE.WORKTREE_READY, path: plan.path, reused: false, baseSha: base.sha };
};

// The base of an existing branch: it must be known, and it must not have changed.
// The commit the branch was made from has to be in the branch still, and in the
// base ref as it is now: a ref that only moved forward is the same base, a
// rewritten one is not.
const knownBase = async (git, plan, meta, head) => {
  if (meta.status === "absent") {
    return { status: "conflict", error: plan.branch + " already exists, and nothing says what it was made from: it cannot continue this batch." };
  }
  // The base is part of what the batch remembers: another base is another
  // batch, even when it holds the same commit.
  if (meta.base !== plan.base) {
    return { status: "conflict", error: "the batch was made from " + (meta.base || "another ref") + ", not from " + plan.base + "." };
  }
  const commit = await git.resolveRef(plan.repoTop, meta.sha);
  if (commit.status === "absent") {
    return { status: "conflict", error: "the commit " + plan.branch + " was made from is not in this repository any more." };
  }
  if (commit.status !== "ok") return { status: "error", error: commit.error };
  const now = await git.resolveRef(plan.repoTop, plan.base);
  if (now.status === "absent") {
    return { status: "error", error: plan.base + " is not a commit here. Run git fetch, then pick another ref." };
  }
  if (now.status !== "ok") return { status: "error", error: now.error };
  const anc = await git.isAncestor(plan.repoTop, meta.sha, now.sha);
  if (anc.status !== "ok") return { status: "error", error: anc.error };
  if (!anc.yes) {
    return { status: "conflict", error: plan.base + " was rewritten, or it is another base: the commit " + plan.branch + " was made from is not in it." };
  }
  const inBranch = await git.isAncestor(plan.repoTop, meta.sha, head);
  if (inBranch.status !== "ok") return { status: "error", error: inBranch.error };
  if (!inBranch.yes) {
    return { status: "conflict", error: plan.branch + " was rewritten: the commit it was made from is not in it any more." };
  }
  return { status: "ok" };
};

// What a checkout of a batch must be: this repository, this path, this branch,
// and (right after it was made) the commit that was checked. One check for a new
// checkout and for a reused one.
const validate = async (git, plan, head = null) => {
  const check = await git.inspectCheckout(plan.path);
  if (check.status !== "ok") return { status: "error", error: check.error };
  if (check.top && check.top !== plan.path) {
    return { status: "error", error: "git made " + plan.path + ", but the checkout there is " + check.top + "." };
  }
  if (plan.commonDir && check.common !== plan.commonDir) {
    return { status: "error", error: plan.path + " belongs to another repository." };
  }
  if (check.branch !== plan.branch) {
    return { status: "error", error: plan.path + " is on " + (check.branch || "nothing") + ", not on " + plan.branch + "." };
  }
  if (head) {
    const at = await git.headSha(plan.path);
    if (at.status !== "ok") return { status: "error", error: at.error };
    if (at.sha !== head) {
      return { status: "error", error: plan.path + " is at " + at.sha + ", not at the checked commit " + head + "." };
    }
  }
  return { status: "ok" };
};

// The space of this batch, if Herdr has one: a space in the batch's checkout,
// on the batch's machine, that has the batch's tab. The name of that tab holds
// the digest of the batch, so it is not a name anybody else would use. A space
// without that tab is somebody else's space: it says nothing about the launch of
// this batch, and it must not stop one.
export const findSpace = (herdr, plan) => {
  const spaces = herdr.spaces() || [];
  const ours = spaces.filter((s) => (s.folder || "") === plan.path && (s.machine || "") === (plan.machine || ""));
  return ours.find((s) => (s.tabs || []).some((t) => t.name === plan.tab)) || null;
};

// What Herdr shows about this batch right now: an agent working in the batch's
// tab, or the tab of the batch without an agent in it, or nothing at all.
//
// The tab without an agent is not a launch that is on its way: the agent may
// have failed to start, and Herdr says nothing that tells the two apart. That is
// what unknown is for.
export const inspectLaunch = (herdr, plan) => {
  const space = findSpace(herdr, plan);
  if (!space) return { state: "", agent: null, space: null };
  const tab = (space.tabs || []).find((t) => t.name === plan.tab) || null;
  const agents = herdr.agents() || [];
  // The agent of this batch is an agent of the batch's own tab, and of that tab
  // by its own id: another tab's agent is another agent, and an agent of another
  // tab with the same name is another agent too.
  const agent = agents.find((a) => a.space === space.id && tab && a.tab === tab.id) || null;
  if (agent) return { state: STATE.AGENT_CONFIRMED, agent, space };
  // The tab says an agent is working in it, even when Herdr's list of the agents
  // does not have it yet.
  if (tab && tab.status) return { state: STATE.AGENT_CONFIRMED, agent: null, space };
  // The batch's tab is there and no agent is in it: the launch did not finish,
  // and nobody can say whether it is still starting or has failed.
  return { state: STATE.LAUNCH_UNKNOWN, agent: null, space };
};

// Start the agent of this batch, at most once. run() is the door to Herdr: it
// throws when the command was not taken, and that is the only proof that nothing
// was started. A launch that was asked for is a request, never a confirmation.
// The claim on the launch is kept in the repository, so a second dialog - or a
// second copy of the app - asks Herdr only when the first one did not.
//
// The claim is the id of the operation: it is made once, before Herdr is asked,
// and it is what says that the launch was asked for. Herdr hands out no id for
// the request, so a dialog that finds nothing but the claim cannot say more
// than "unknown" - and it must not ask again.
//
// The claim is not an exactly-once guarantee. It is a ref of one clone of the
// repository: another clone, another machine, or a hand-made ref can ask Herdr
// a second time, and Git and Herdr cannot be made to answer at the same moment.
// What the claim does say is that one checkout of one repository is asked once.
export const launchAgent = async (herdr, plan, git) => {
  const seen = inspectLaunch(herdr, plan);
  if (seen.state === STATE.AGENT_CONFIRMED) return { state: STATE.AGENT_CONFIRMED, agent: seen.agent, error: "" };
  // The batch's tab is there and no agent is in it: the launch did not finish,
  // and nobody can say whether it is still starting or has failed. Nothing is
  // asked of it a second time - a person decides, after looking at Herdr.
  if (seen.state === STATE.LAUNCH_UNKNOWN) return { state: STATE.LAUNCH_UNKNOWN, agent: null, error: "" };
  // The claim is the memory of the launch: it is made before Herdr is asked, so
  // two dialogs that ask at the same time ask once. A space alone is not a
  // launch of this batch: it may be any space in the checkout's folder.
  const claim = await claimLaunch(git, plan);
  if (claim.status === "error") return { state: STATE.LAUNCH_UNKNOWN, agent: null, error: claim.error };
  if (claim.status === "taken") {
    // The launch was asked for already. The space shows it on its way; when
    // nothing shows it, nobody can say what became of it.
    return { state: STATE.LAUNCH_UNKNOWN, agent: null, error: "" };
  }
  let answer = null;
  try {
    answer = herdr.run("space.new", { folder: plan.path, machine: plan.machine || "", tab: plan.tab, argv: plan.argv, task: plan.task });
  } catch (e) {
    // The command was not taken: nothing was started, and the claim is given back.
    const given = await releaseLaunch(git, plan, claim.sha);
    // The claim is still there: nobody may ask for a launch a second time, and
    // nothing says what became of this one.
    if (given.status !== "ok") return { state: STATE.LAUNCH_UNKNOWN, agent: null, error: given.error };
    return { state: STATE.LAUNCH_FAILED, agent: null, error: String(e && e.message ? e.message : e) };
  }
  // Herdr's run() answers with null: the command was sent, and Herdr shows the
  // space when it makes it. A promise, if one ever comes, is waited for: a
  // refusal after the fact is not a proof that nothing was started, so the claim
  // stays and the state is unknown.
  if (answer && typeof answer.then === "function") {
    try {
      await answer;
    } catch (e) {
      return { state: STATE.LAUNCH_UNKNOWN, agent: null, error: "Herdr refused the launch after it was sent: nobody can say whether an agent was started." };
    }
  }
  return { state: STATE.LAUNCH_REQUESTED, agent: null, error: "" };
};

// The claim itself: git makes the ref once, and says so when it is already there.
const claimLaunch = async (git, plan) => {
  const ref = launchRef(plan.id);
  const head = await git.headSha(plan.path);
  if (head.status !== "ok") return { status: "error", ref, sha: "", error: head.error };
  const made = await git.createRef(plan.repoTop, ref, head.sha);
  if (made.status === "ok") return { status: "ok", ref, sha: head.sha };
  if (made.status === "taken") return { status: "taken", ref, sha: "", error: "" };
  return { status: "error", ref, sha: "", error: made.error };
};

// The claim is given back when Herdr did not take the launch at all.
const releaseLaunch = async (git, plan, sha) => {
  return git.deleteRef(plan.repoTop, launchRef(plan.id), sha);
};

// Give the claim of the launch back, when a person says so. The claim is the
// only thing that keeps a second agent from being started, so it is given back
// only when Herdr shows that nothing of this batch is working: an agent in the
// batch's tab, or the tab of the batch without an agent in it - the agent may
// still be starting, and nobody can say that it is not.
//
// Even when Herdr shows nothing, the answer is only what Herdr shows now: Git
// cannot be made to answer at the same moment as Herdr, so a launch that is
// being processed right now is not seen by this check. The claim is removed
// only when it still holds what it held when it was looked at.
export const releaseClaim = async (herdr, git, plan) => {
  const seen = inspectLaunch(herdr, plan);
  if (seen.state === STATE.AGENT_CONFIRMED) {
    return { status: "refused", error: "An agent is working in this checkout now: the claim stays." };
  }
  if (seen.state === STATE.LAUNCH_UNKNOWN) {
    return { status: "refused", error: "Herdr has the tab of the batch, but no agent is in it: the agent may still be starting. Close the tab in Herdr first - the claim stays." };
  }
  const ref = launchRef(plan.id);
  const claim = await git.readRef(plan.repoTop, ref);
  if (claim.status !== "ok") return { status: "error", error: "There is no claim to give back." };
  const given = await git.deleteRef(plan.repoTop, ref, claim.sha);
  if (given.status === "taken") {
    return { status: "error", error: "The claim was changed while you were looking at it: it was not removed." };
  }
  if (given.status !== "ok") return { status: "error", error: given.error };
  return { status: "ok", error: "" };
};
