// Pure helpers for the github mod: no Herdr imports, so a plain node run can
// check them (selfcheck.mjs).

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

// Git's own rules, roughly: what git refuses in a ref name, and what it does not.
export const badBranch = (text) =>
  /\s|\.\.|~|\^|:|\?|\*|\[|\\|\/|@\{|^-|^\.|\/$/.test(String(text || ""));
