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

// A checkout on disk: which repository is it part of, which branch is it on. Every
// fact that is asked for is a fact that is read: a command that failed is an error,
// never an empty value. The path itself is not asked about: git's own list of the
// worktrees says which paths are checkouts, and git says the rest.
export const inspectCheckout = async (exec, path, on) => {
  const top = await run(exec, ["-C", path, "rev-parse", "--path-format=absolute", "--show-toplevel"], { on });
  if (top.code !== 0) {
    return { status: "error", exists: null, top: "", branch: "", common: "", error: top.stderr || "git could not look at " + path };
  }
  const branch = await run(exec, ["-C", path, "rev-parse", "--abbrev-ref", "HEAD"], { on });
  if (branch.code !== 0) {
    return { status: "error", exists: null, top: "", branch: "", common: "", error: branch.stderr || "git could not read the branch of " + path };
  }
  const common = await run(exec, ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"], { on });
  if (common.code !== 0) {
    return { status: "error", exists: null, top: "", branch: "", common: "", error: common.stderr || "git could not read the repository of " + path };
  }
  return {
    status: "ok",
    exists: true,
    top: top.stdout,
    branch: branch.stdout,
    common: common.stdout,
  };
};

// Whether a local branch exists. A failed lookup is an error, not "no branch".
export const branchExists = async (exec, cwd, on, branch) => {
  const r = await run(exec, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], { cwd, on });
  if (r.code === 0) return { status: "ok", exists: true, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "ok", exists: false, error: "" };
  return { status: "error", exists: null, error: r.stderr || "git could not read the branch" };
};

// The value of a ref: "ok" with it, "absent" when there is none, "error" when
// git could not tell. This is where a batch keeps what it must not forget.
export const readRef = async (exec, cwd, on, ref) => {
  const r = await run(exec, ["rev-parse", "--verify", "--quiet", ref], { cwd, on });
  if (r.code === 0) return { status: "ok", sha: r.stdout, error: "" };
  if (r.code === 1 && !r.stderr) return { status: "absent", sha: "", error: "" };
  return { status: "error", sha: "", error: r.stderr || "git could not read " + ref };
};

// The refs under a prefix: "ok" with the list, "error" when git could not
// tell. The list is empty when there is none - git says so, not us.
export const refsUnder = async (exec, cwd, on, prefix) => {
  const r = await run(exec, ["for-each-ref", "--format=%(refname) %(objectname)", prefix], { cwd, on });
  if (r.code !== 0) return { status: "error", refs: [], error: r.stderr || "git could not read " + prefix };
  const refs = [];
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const at = line.indexOf(" ");
    if (at < 0) continue;
    refs.push({ ref: line.slice(0, at), sha: line.slice(at + 1).trim() });
  }
  return { status: "ok", refs, error: "" };
};

// A ref that is made once. Git compares and swaps: the empty old value means
// "it must not exist", so two operations cannot both make it, and no length of a
// hash is assumed. A ref that is already there is not an error, it is a fact.
export const createRef = async (exec, cwd, on, ref, sha) => {
  const r = await run(exec, ["update-ref", ref, sha, ""], { cwd, on });
  if (r.code === 0) return { status: "ok", ref, error: "" };
  const now = await readRef(exec, cwd, on, ref);
  if (now.status === "ok") return { status: "taken", ref, error: "" };
  return { status: "error", ref, error: r.stderr || "git could not keep " + ref };
};

// A ref that is given back, and only when it still holds what we put there: a
// claim that somebody else changed in the meantime is not ours to remove.
export const deleteRef = async (exec, cwd, on, ref, sha) => {
  const args = sha ? ["update-ref", "-d", ref, sha] : ["update-ref", "-d", ref];
  const r = await run(exec, args, { cwd, on });
  if (r.code === 0) return { status: "ok", error: "" };
  if (/does not match|cannot lock ref/i.test(r.stderr || "")) {
    return { status: "taken", error: r.stderr || "the ref " + ref + " holds something else now" };
  }
  if (!sha) {
    const now = await readRef(exec, cwd, on, ref);
    if (now.status === "absent") return { status: "ok", error: "" };
  }
  return { status: "error", error: r.stderr || "git could not remove " + ref };
};

// The hash of a text, by git: it hashes the same everywhere, and the mod needs
// no crypto of its own. The text is an argument of the shell, never a part of
// the command, so nothing in it can become a command.
export const hashText = async (exec, cwd, on, text) => {
  let r;
  try {
    r = await exec("sh", ["-c", 'printf %s "$1" | git hash-object --stdin', "sh", String(text)], { cwd, on });
  } catch (e) {
    return { status: "error", hash: "", error: String(e && e.message ? e.message : e) };
  }
  const hash = String((r && r.stdout) || "").trim().toLowerCase();
  if (!r || r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(hash)) {
    return { status: "error", hash: "", error: (r && r.stderr) || "git could not hash the text" };
  }
  return { status: "ok", hash, error: "" };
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
  readRef: (cwd, ref) => readRef(exec, cwd, on, ref),
  refsUnder: (cwd, prefix) => refsUnder(exec, cwd, on, prefix),
  createRef: (cwd, ref, sha) => createRef(exec, cwd, on, ref, sha),
  deleteRef: (cwd, ref, sha) => deleteRef(exec, cwd, on, ref, sha),
  hashText: (cwd, text) => hashText(exec, cwd, on, text),
  isAncestor: (cwd, older, newer) => isAncestor(exec, cwd, on, older, newer),
  headSha: (cwd) => headSha(exec, cwd, on),
  addWorktree: (cwd, opts) => addWorktree(exec, cwd, on, opts),
});
