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

// Where a batch keeps what it must not forget: the ref it was made from, and the
// commit that ref was at. Git's own configuration is the memory of the checkout.
const baseKey = (id) => "batch." + id + ".base";
const baseShaKey = (id) => "batch." + id + ".base-sha";

// The claim on the launch of a batch: one ref per batch, made once. Two dialogs
// that ask at the same time: only the one that made the ref asks Herdr.
export const launchRef = (id) => "refs/herdr/batch-launch/" + id;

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
    // The checkout is reused only when it is still this batch's: its base must
    // not have changed while nobody was looking.
    const base = await sameBase(git, plan);
    if (base.status !== "ok") return base;
    const made = await validate(git, plan);
    if (made.status !== "ok") return made;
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
    // An existing branch continues this batch: where it comes from must be known,
    // and it must not change silently.
    const base = await sameBase(git, plan);
    if (base.status !== "ok") return base;
    const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: null, timeout: plan.timeout });
    if (made.status !== "ok") return { status: "error", error: made.error };
    const check = await validate(git, plan);
    if (check.status !== "ok") return check;
    return { status: "ok", path: plan.path, reused: false };
  }
  const base = await git.resolveRef(plan.repoTop, plan.base);
  if (base.status === "absent") {
    return { status: "error", error: plan.base + " is not a commit here. Run git fetch, then pick another ref." };
  }
  if (base.status !== "ok") return { status: "error", error: base.error };
  // The checkout is made from the commit that was checked, not from the name of
  // the ref: the ref may move between the check and the worktree.
  const made = await git.addWorktree(plan.repoTop, { path: plan.path, branch: plan.branch, base: base.sha, timeout: plan.timeout });
  if (made.status !== "ok") return { status: "error", error: made.error };
  const wrote = await git.writeConfig(plan.repoTop, baseKey(plan.id), plan.base);
  if (wrote.status !== "ok") return { status: "error", error: wrote.error };
  const sha = await git.writeConfig(plan.repoTop, baseShaKey(plan.id), base.sha);
  if (sha.status !== "ok") return { status: "error", error: sha.error };
  const check = await validate(git, plan, base.sha);
  if (check.status !== "ok") return check;
  return { status: "ok", path: plan.path, reused: false, baseSha: base.sha };
};

// The base of an existing branch: it must be known, and it must not have changed.
// The branch continues the batch when it was made from the same ref, and that ref
// still holds the commit it was made from (a ref that only moved forward is the
// same base; a rewritten one is not).
const sameBase = async (git, plan) => {
  const ref = await git.readConfig(plan.repoTop, baseKey(plan.id));
  if (ref.status === "error") return { status: "error", error: ref.error };
  if (ref.status === "absent") {
    return { status: "conflict", error: plan.branch + " already exists, and nothing says what it was made from: it cannot continue this batch." };
  }
  const sha = await git.readConfig(plan.repoTop, baseShaKey(plan.id));
  if (sha.status === "error") return { status: "error", error: sha.error };
  if (sha.status === "absent") {
    return { status: "conflict", error: plan.branch + " already exists, and the commit it was made from is not known: it cannot continue this batch." };
  }
  if (ref.value !== plan.base) {
    return { status: "conflict", error: plan.branch + " was made from " + ref.value + ", not from " + plan.base + "." };
  }
  const now = await git.resolveRef(plan.repoTop, plan.base);
  if (now.status === "absent") return { status: "error", error: plan.base + " is not a commit here." };
  if (now.status !== "ok") return { status: "error", error: now.error };
  const anc = await git.isAncestor(plan.repoTop, sha.value, now.sha);
  if (anc.status !== "ok") return { status: "error", error: anc.error };
  if (!anc.yes) {
    return { status: "conflict", error: plan.base + " was rewritten: the commit " + plan.branch + " was made from is not in it any more." };
  }
  return { status: "ok" };
};

// What a checkout of a batch must be: this repository, this path, this branch,
// and (right after it was made) the commit that was checked. One check for a new
// checkout and for a reused one.
const validate = async (git, plan, head = null) => {
  const check = await git.inspectCheckout(plan.path);
  if (check.status !== "ok") return { status: "error", error: check.error };
  if (!check.exists) return { status: "error", error: "git made " + plan.path + ", but there is no checkout there." };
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

// The space of this batch, if Herdr has one: it is the one whose folder is the
// batch's checkout, on the batch's machine.
export const findSpace = (herdr, plan) => {
  const spaces = herdr.spaces() || [];
  return spaces.find((s) => (s.folder || "") === plan.path && (s.machine || "") === (plan.machine || "")) || null;
};

// What Herdr shows about this batch right now: an agent working in its checkout,
// a launch on its way (the space is there, the agent is not), or nothing at all.
export const inspectLaunch = (herdr, plan) => {
  const space = findSpace(herdr, plan);
  if (!space) return { state: "", agent: null, space: null };
  const tab = (space.tabs || []).find((t) => t.name === plan.tab) || null;
  const agents = herdr.agents() || [];
  const agent = agents.find((a) => a.space === space.id && (!tab || a.tab === tab.id || a.tab_name === plan.tab)) || null;
  if (agent) return { state: LAUNCH.CONFIRMED, agent, space };
  // A space without its tab is a launch that did not finish, not the absence of one.
  return { state: LAUNCH.REQUESTED, agent: null, space };
};

// Start the agent of this batch, at most once. run() is fire-and-forget: a launch
// that was asked for is a request, never a confirmation. The claim on the launch
// is kept in the repository, so a second dialog - or a second copy of the app -
// asks Herdr only when the first one did not.
export const launchAgent = async (herdr, plan, exec) => {
  const seen = inspectLaunch(herdr, plan);
  if (seen.state === LAUNCH.CONFIRMED) return { state: LAUNCH.CONFIRMED, agent: seen.agent, error: "" };
  // The claim is the memory of the launch: it is made before Herdr is asked, so
  // two dialogs that ask at the same time ask once. A space alone is not a
  // launch of this batch: it may be any space in the checkout's folder.
  const claim = await claimLaunch(exec, plan);
  if (claim.status === "error") return { state: LAUNCH.UNKNOWN, agent: null, error: claim.error };
  if (claim.status === "taken") {
    // The launch was asked for already. The space shows it on its way; when
    // nothing shows it, nobody can say what became of it.
    if (seen.space) return { state: LAUNCH.REQUESTED, agent: null, error: "" };
    return { state: LAUNCH.UNKNOWN, agent: null, error: "" };
  }
  try {
    herdr.run("space.new", { folder: plan.path, machine: plan.machine || "", tab: plan.tab, argv: plan.argv, task: plan.task });
  } catch (e) {
    await releaseLaunch(exec, plan);
    return { state: LAUNCH.FAILED, agent: null, error: String(e && e.message ? e.message : e) };
  }
  return { state: LAUNCH.REQUESTED, agent: null, error: "" };
};

// The claim itself: git makes the ref once, and says so when it is already there.
const claimLaunch = async (exec, plan) => {
  const ref = launchRef(plan.id);
  const head = await exec("git", ["rev-parse", "HEAD"], { cwd: plan.path, on: plan.machine || undefined });
  const sha = String((head && head.stdout) || "").trim();
  if (!sha) return { status: "error", ref, error: "git could not read the commit of " + plan.path };
  // The ref must not exist yet: git says so when it is already there.
  const made = await exec("git", ["update-ref", ref, sha, "0".repeat(40)], { cwd: plan.repoTop, on: plan.machine || undefined });
  if (made && made.code === 0) return { status: "ok", ref };
  const stderr = String((made && made.stderr) || "");
  if (/already exists/i.test(stderr)) return { status: "taken", ref };
  return { status: "error", ref, error: stderr || "git could not keep the claim on the launch" };
};

// The claim is given back when Herdr did not take the launch at all.
const releaseLaunch = async (exec, plan) => {
  await exec("git", ["update-ref", "-d", launchRef(plan.id)], { cwd: plan.repoTop, on: plan.machine || undefined });
};
