// The pull request of a branch, and the place of an agent in a worktree.
//
// The number of a pull request is GitHub's own: a branch named after the issues it fixes says
// nothing of it, so GitHub is asked, in the folder of the worktree, and its answer is kept for
// a while. A number does not change, so the answer is asked again only when it is old.

// How long an answer of GitHub is kept, in ms. The number of a pull request does not change;
// the answer is asked again when the worktree is a new one, or when it is this old.
export const FRESH = 5 * 60 * 1000;

// What GitHub says about the pull request of a branch: { number, url }. Nothing else is a pull
// request: a number that is not one, or a link that is not a pull request, is no answer at all.
export function parsePr(text) {
  const line = String(text ?? "").trim().split("\n").at(-1) ?? "";
  let value = null;
  try { value = JSON.parse(line); } catch { return null; }
  const number = Number(value?.number);
  const url = String(value?.url ?? "");
  if (!Number.isInteger(number) || number <= 0) return null;
  if (!/^https:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+$/.test(url)) return null;
  return { number, url };
}

// Where each agent works: the folder it works in, the branch there, and the machine it is on.
// The address of an agent on another machine has the machine in front of it.
export function placeOf(list, all) {
  const panes = new Map((all ?? []).map(p => [p.pane, p]));
  const out = new Map();
  for (const a of list ?? []) {
    const pane = panes.get(a.pane);
    if (!pane?.cwd) continue;
    out.set(a.address, {
      cwd: pane.cwd,
      branch: pane.branch ?? null,
      machine: String(a.address ?? "").includes("/") ? String(a.address).split("/")[0] : null,
    });
  }
  return out;
}

// The key of an answer: the worktree and the branch in it. One worktree on two branches is two
// answers, and the same branch in two worktrees is two answers too.
export const cacheKey = (cwd, branch) => `${cwd}\u0000${branch ?? ""}`;
