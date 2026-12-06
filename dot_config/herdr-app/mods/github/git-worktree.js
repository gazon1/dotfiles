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
// Only git's own words count: a permission denied is not an absent directory.
const notThere = (stderr) => /no such file or directory/i.test(stderr);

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

// A value in the repository's own configuration: where a batch keeps what it must
// not forget. A value that is not there is "absent", not an error.
export const readConfig = async (exec, cwd, on, key) => {
  const r = await run(exec, ["config", "--get", key], { cwd, on });
  if (r.code === 0) return { status: "ok", value: r.stdout, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "absent", value: "", error: "" };
  return { status: "error", value: "", error: r.stderr || "git could not read " + key };
};

export const writeConfig = async (exec, cwd, on, key, value) => {
  const r = await run(exec, ["config", key, value], { cwd, on });
  if (r.code !== 0) return { status: "error", error: r.stderr || "git could not write " + key };
  return { status: "ok", error: "" };
};

// Whether one commit is in the history of another: the commit a branch was made
// from is still there when the ref it was chosen from only moved forward.
export const isAncestor = async (exec, cwd, on, older, newer) => {
  const r = await run(exec, ["merge-base", "--is-ancestor", older, newer], { cwd, on });
  if (r.code === 0) return { status: "ok", yes: true, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "ok", yes: false, error: "" };
  return { status: "error", yes: null, error: r.stderr || "git could not compare the commits" };
};

// The commit a checkout is at.
export const headSha = async (exec, cwd, on) => {
  const r = await run(exec, ["rev-parse", "HEAD"], { cwd, on });
  if (r.code !== 0) return { status: "error", sha: "", error: r.stderr || "git could not read HEAD" };
  return { status: "ok", sha: r.stdout, error: "" };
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
  resolveRef: (cwd, ref) => resolveRef(exec, cwd, on, ref),
  readConfig: (cwd, key) => readConfig(exec, cwd, on, key),
  writeConfig: (cwd, key, value) => writeConfig(exec, cwd, on, key, value),
  isAncestor: (cwd, older, newer) => isAncestor(exec, cwd, on, older, newer),
  headSha: (cwd) => headSha(exec, cwd, on),
  addWorktree: (cwd, opts) => addWorktree(exec, cwd, on, opts),
});
