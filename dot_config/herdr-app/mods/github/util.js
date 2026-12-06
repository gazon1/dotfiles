// Pure helpers for the github mod: no Herdr imports, so a plain node run can
// check them (selfcheck.mjs). The one that asks git takes the exec it is given.

export const msg = (e) => String(e && e.message ? e.message : e).slice(0, 300);
export const head = (s) => (s || "").split("\n").map((l) => l.trim()).find(Boolean) || "";

export const tilde = (path, userHome) => {
  const p = String(path || "").replace(/\\/g, "/");
  const h = String(userHome || "").replace(/\\/g, "/");
  return h && p.startsWith(h) ? "~" + p.slice(h.length) : path;
};

export const ago = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 5 ? "now" : s < 60 ? s + "s" : s < 3600 ? Math.round(s / 60) + "m" : Math.round(s / 3600) + "h";
};

// A branch-safe slug; symbol-only text still gets a stable, distinct name.
export const slug = (text) => {
  const normalized = String(text || "").normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
  if (name) return name;
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return "branch-" + (hash >>> 0).toString(16).padStart(8, "0");
};

export const branchName = (issue) => "feature/" + issue.number + "-" + slug(issue.title);

export const issueNumber = (text) => {
  const t = String(text || "").trim();
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/\/(?:issues|pull)\/(\d+)\/?(?:[?#].*)?$/);
  return m ? Number(m[1]) : null;
};

// owner/repo, https://host/owner/repo(.git), git@host:owner/repo(.git).
export const REPO_URL = /^(?:(?:https?|ssh|git):\/\/)?(?:[^@\/\s]+@)?([^:\/\s]+)[:\/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

export const parseRepo = (raw) => {
  const m = String(raw || "").trim().match(REPO_URL);
  if (!m) return null;
  return { host: m[1], ownerRepo: m[2], name: m[2].split("/").at(-1) };
};

// Git has the last word on what a branch may be called: ask it, and take its answer.
// The name is checked with `git check-ref-format --branch`, the same rule git uses when it
// creates one, so a name the mod suggests is a name git can make. Returns "" when git takes
// the name, and the reason when it does not.
export const branchProblem = async (exec, name, cwd, on) => {
  const raw = String(name ?? "");
  const text = raw.trim();
  if (!text) return "Type a branch name.";
  // What is checked is what is used: a name with a space around it is not the
  // name that was typed, and git would not take it either.
  if (raw !== text) return "A branch name cannot begin or end with a space.";
  let r;
  try {
    r = await exec("git", ["check-ref-format", "--branch", text], { cwd, on });
  } catch (e) {
    return "Could not ask git: " + msg(e);
  }
  if (!r || r.code !== 0) return head(r.stderr).replace(/^fatal:\s*/, "") || "That is not a valid git branch name.";
  // A shorthand (@{-1}) is expanded by git: it is not a name of its own.
  if (String(r.stdout || "").trim() !== text) return "That is not a valid git branch name.";
  return "";
};
