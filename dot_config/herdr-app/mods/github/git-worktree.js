// Git worktree operations for the batch flow. The exec function is injected, so a
// plain node run can check them (git-worktree.test.mjs). No Herdr imports.
//
// The golden rule of this module: a failed check is never "the thing is absent".
// Every operation answers "ok" with what it found, or "error" with why it could
// not tell. Only git itself may say that something is not there.

const trim = (s) => String(s || "").trim();

async function run(exec, args, { cwd, on, timeout } = {}) {
  const options = { cwd, on };
  if (timeout) options.timeout = timeout;
  try {
    const r = await exec("git", args, options);
    return { code: r.code ?? 0, stdout: trim(r.stdout), stderr: trim(r.stderr) };
  } catch (e) {
    return { code: -1, stdout: "", stderr: trim(e && e.message ? e.message : e) };
  }
}

// Git could not look at all because the path is not there (as opposed to broken).
const notThere = (stderr) => /no such file or directory|cannot change to/i.test(stderr);

// The worktrees git knows about. A failed listing is an error, never an empty list.
export const worktrees = async (exec, cwd, on) => {
  const r = await run(exec, ["worktree", "list", "--porcelain"], { cwd, on });
  if (r.code !== 0) return { status: "error", error: r.stderr || "git worktree list failed", list: [] };
  const list = [];
  let current = null;
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = { path: line.slice(9).trim(), branch: "", head: "" };
      list.push(current);
    } else if (current && line.startsWith("branch ")) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice(5).trim();
    }
  }
  return { status: "ok", error: "", list };
};

// A checkout on disk: is it there, which repository is it part of, which branch
// is it on. A path that holds no checkout is reported as such, not as an error.
export const inspectCheckout = async (exec, path, on) => {
  const top = await run(exec, ["-C", path, "rev-parse", "--path-format=absolute", "--show-toplevel"], { on });
  if (top.code !== 0) {
    // Only git itself may say that the path is not there.
    if (notThere(top.stderr)) return { status: "ok", exists: false, top: "", branch: "", common: "" };
    if (/not a git repository/i.test(top.stderr)) return { status: "ok", exists: true, top: "", branch: "", common: "" };
    return { status: "error", exists: null, top: "", branch: "", common: "", error: top.stderr || "git could not look at " + path };
  }
  const branch = await run(exec, ["-C", path, "rev-parse", "--abbrev-ref", "HEAD"], { on });
  const common = await run(exec, ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"], { on });
  return {
    status: "ok",
    exists: true,
    top: top.stdout,
    branch: branch.code === 0 ? branch.stdout : "",
    common: common.code === 0 ? common.stdout : "",
  };
};

// Whether a local branch exists. A failed lookup is an error, not "no branch".
export const branchExists = async (exec, cwd, on, branch) => {
  const r = await run(exec, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], { cwd, on });
  if (r.code === 0) return { status: "ok", exists: true, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "ok", exists: false, error: "" };
  return { status: "error", exists: null, error: r.stderr || "git could not read the branch" };
};

// Where a branch was made from, as git's own reflog says it.
export const branchOrigin = async (exec, cwd, on, branch) => {
  const r = await run(exec, ["reflog", "show", "--format=%gs", "-n", "1", "refs/heads/" + branch], { cwd, on });
  if (r.code !== 0) return { status: "error", base: null, error: r.stderr || "git could not read the history of the branch" };
  const m = /^branch: Created from (.+)$/.exec(r.stdout.trim());
  return { status: "ok", base: m ? m[1].trim() : null, error: "" };
};

// The commit a ref points at: "ok" with it, "absent" when there is none,
// "error" when git could not tell.
export const resolveRef = async (exec, cwd, on, ref) => {
  const r = await run(exec, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd, on });
  if (r.code === 0) return { status: "ok", sha: r.stdout, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "absent", sha: "", error: "" };
  return { status: "error", sha: "", error: r.stderr || "git could not read " + ref };
};

// Add a worktree: a new branch from a base, or an existing branch.
export const addWorktree = async (exec, cwd, on, { path, branch, base, timeout }) => {
  const args = base ? ["worktree", "add", "-b", branch, path, base] : ["worktree", "add", path, branch];
  const r = await run(exec, args, { cwd, on, timeout });
  if (r.code !== 0) return { status: "error", error: r.stderr || "git worktree add failed" };
  return { status: "ok", error: "" };
};

// The git operations of this mod, bound to one exec and one machine.
export const createGit = (exec, on) => ({
  worktrees: (cwd) => worktrees(exec, cwd, on),
  inspectCheckout: (path) => inspectCheckout(exec, path, on),
  branchExists: (cwd, branch) => branchExists(exec, cwd, on, branch),
  branchOrigin: (cwd, branch) => branchOrigin(exec, cwd, on, branch),
  resolveRef: (cwd, ref) => resolveRef(exec, cwd, on, ref),
  addWorktree: (cwd, opts) => addWorktree(exec, cwd, on, opts),
});
