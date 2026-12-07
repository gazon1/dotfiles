// What GitHub knows about a repository: its open pull requests, its workflow runs and its
// releases, read with the `gh` program on the repository's own machine. The panel shows them
// as marks beside what git shows. Nothing here changes anything on GitHub.
//
// A repository that is not on GitHub, or a machine without `gh` or not logged in to it, has
// no marks, and nothing says so: the panel is about git first.

import { exec } from "herdr";

const TIMEOUT = 20000;
const MOST = 60;

// The worse of two states, for a commit or a pull request with several checks.
const ORDER = ["fail", "running", "pass"];
const worse = (a, b) => (!a ? b : !b ? a : ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b);

// One check as "fail", "running", "pass" or null (it doesn't count: skipped, neutral).
function state(status, conclusion) {
  const s = String(status ?? "").toLowerCase(), c = String(conclusion ?? "").toLowerCase();
  if (["failure", "error", "timed_out", "cancelled", "action_required", "startup_failure"].includes(c || s)) return "fail";
  if (["in_progress", "queued", "pending", "waiting", "requested", "expected"].includes(s) && !c) return "running";
  if (c === "success" || s === "success") return "pass";
  return null;
}

async function json(args, cwd, on) {
  const r = await exec("gh", args, { cwd, on, timeout: TIMEOUT });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "gh failed");
  return JSON.parse(r.stdout || "null");
}

// The repository as GitHub names it: { name: "owner/repo", url, defaultBranch }, or null when
// it is not there (or `gh` is not, or is not logged in).
export async function repo(cwd, on) {
  try {
    const r = await json(["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], cwd, on);
    return r?.url ? { name: r.nameWithOwner, url: r.url, defaultBranch: r.defaultBranchRef?.name ?? null } : null;
  } catch { return null; }
}

// The link a reviewer can open: the pull request's own page, or the page where it would be
// made (the branch against the default branch). A branch name is not a link: nothing can
// open it, and what is to be reviewed is on GitHub.
// The comparison is only a link when the branch is on GitHub (`published`) and GitHub said
// which branch it is compared against: a link to a comparison that does not exist opens
// nothing, and "main" is not the answer when GitHub gave no default branch.
export function prLink(pr, repo, branch, published) {
  if (pr?.url) return pr.url;
  if (repo?.url && branch) {
    if (!published) return `branch ${branch} (not published yet)`;
    if (!repo.defaultBranch) return `branch ${branch} (GitHub gave no default branch)`;
    const base = repo.defaultBranch.split("/").map(encodeURIComponent).join("/");
    return `${repo.url}/compare/${base}...${branch.split("/").map(encodeURIComponent).join("/")}`;
  }
  return pr?.number ? `#${pr.number}` : (branch ? `branch ${branch}` : "current PR");
}

// The merged pull request of a branch, when it can be proven: the branch, and the commit it
// merged. A branch that was deleted and made again is at another commit, and the pull
// request of the old one is not its own.
export function mergedOf(merged, branch, sha) {
  if (!branch || !sha) return null;
  return (merged ?? []).find((p) => p.branch === branch && p.oid && p.oid === sha) ?? null;
}

// The merged pull request of one branch, asked for that branch alone: the pull request of a
// branch can be older than the last few dozen, and only the one of that branch matters.
export async function mergedOfBranch(cwd, on, branch) {
  const list = await json(["pr", "list", "--state", "merged", "--head", branch, "--limit", "10",
    "--json", "number,title,url,headRefName,headRefOid,mergedAt"], cwd, on);
  return (list ?? []).map((p) => ({ branch: p.headRefName, oid: p.headRefOid, number: p.number,
    title: p.title, url: p.url, at: p.mergedAt }));
}

// One open pull request as the panel lists it: the branch it is about, its checks, and the
// job that failed, when one did.
export function prEntry(p) {
  let checks = null, failure = null;
  for (const c of p.statusCheckRollup ?? []) {
    const result = state(c.status ?? c.state, c.conclusion);
    checks = worse(checks, result);
    if (result === "fail" && !failure?.id) {
      const check = failedCheck(c);
      if (check.id || !failure) failure = check;
    }
  }
  // `cross`: from a fork. Its branch has the name of one here only by chance, unless it is
  // of the same commit (main.js looks). `jobs`: every check, for the panel's list of them.
  return { branch: p.headRefName, oid: p.headRefOid, cross: Boolean(p.isCrossRepository),
    number: p.number, title: p.title, url: p.url, draft: Boolean(p.isDraft), checks,
    jobs: jobsOf(p.statusCheckRollup), failure, conflict: conflicting(p), merge: p.mergeStateStatus ?? null };
}

// Whether GitHub says the pull request cannot be merged as it is: it has conflicts with the
// branch it is compared against. `UNKNOWN` means GitHub is still computing it, which is not
// a conflict and must not be shown as one.
export function conflicting(p) {
  return p?.mergeable === "CONFLICTING" || p?.mergeStateStatus === "DIRTY";
}

// The open pull requests of one branch, asked for by name: the list of all of them is cut
// off, and the pull request of the branch shown may be outside of it.
export async function prsOfBranch(cwd, on, branch) {
  try {
    const list = await json(["pr", "list", "--state", "open", "--head", branch, "--limit", "20",
      "--json", "number,title,headRefName,headRefOid,isDraft,isCrossRepository,url,statusCheckRollup,mergeable,mergeStateStatus"], cwd, on);
    return { status: "ok", data: (list ?? []).map(prEntry), error: "" };
  } catch (e) {
    return { status: "error", data: [], error: String(e?.message ?? e) };
  }
}

// gh accepts HOST/OWNER/REPO, also on Enterprise. Pin it to the selected run's
// address: a remote or the focused folder can change while the window stays open.
export function runRepo(run, repoUrl) {
  // The address is read with the platform's own parser, so an Enterprise host
  // of its own is read the same way as github.com.
  let url, repo;
  try { url = new URL(run?.url || ""); repo = new URL(repoUrl || ""); } catch { return null; }
  if (url.protocol !== "https:" || repo.protocol !== "https:") return null;
  if (url.host.toLowerCase() !== repo.host.toLowerCase()) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 5 || parts[2] !== "actions" || parts[3] !== "runs") return null;
  if (parts[4] !== String(run.id)) return null;
  return url.host + "/" + parts[0] + "/" + parts[1];
}

export async function failedJobs(run, cwd, on, repo) {
  const data = await json(["run", "view", String(run.id), "--repo", repo, "--json", "jobs"], cwd, on);
  return (data?.jobs ?? []).filter((job) => job.databaseId && state(job.status, job.conclusion) === "fail")
    .map((job) => ({ id: String(job.databaseId), name: job.name, conclusion: job.conclusion,
      steps: (job.steps ?? []).filter((s) => state(s.status, s.conclusion) === "fail").map((s) => s.name) }));
}

// Bound the stream BEFORE it goes over a remote connection or enters the JS engine.
// The last line carries gh's exit status: tail's alone would report success even for
// an expired log. Losing the leading marker means the byte limit was reached.
const LOG = `{
  printf 'BEGIN_LOG\\n'
  gh run view --job "$1" --repo "$2" --log-failed 2>&1
  printf '\\n%s\\n' "$?"
} | tail -c 32768`;

export async function failedLog(id, cwd, on, repo) {
  const result = await exec("sh", ["-c", LOG, "gh-log", String(id), repo], { cwd, on, timeout: 60000 });
  const body = result.stdout || "", end = /\n(\d+)\n?$/.exec(body);
  if (result.code !== 0 || !end) throw new Error(result.stderr?.trim() || "Could not read the job log.");
  const whole = body.startsWith("BEGIN_LOG\n");
  const raw = body.slice(whole ? 10 : 0, end.index).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd();
  if (end[1] !== "0") throw new Error(raw.slice(-700).trim() || "GitHub could not provide the job log.");
  const lines = raw.split(/\r?\n/);
  return (!whole || lines.length > 160 ? "… earlier output omitted …\n" : "") + lines.slice(-160).join("\n");
}

// Every check of a pull request as the panel lists them: { name, workflow, state, url, id, job,
// ms }. The run and job are GitHub Actions' ids, when the link is one: a check from another
// provider has its link only. `ms`: how long it took, once it has finished.
function jobsOf(list) {
  return (list ?? []).map((c) => {
    const url = c.detailsUrl || c.targetUrl || "";
    const run = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?(?:[/?#]|$)/.exec(url);
    const from = Date.parse(c.startedAt ?? ""), to = Date.parse(c.completedAt ?? "");
    return { name: c.name || c.context || "Check", workflow: c.workflowName || null,
      state: state(c.status ?? c.state, c.conclusion), url, id: run?.[1] ?? null, job: run?.[2] ?? null,
      ms: Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : null };
  });
}

// How the checks of a pull request came out: { pass, running, fail, other }. `other` is what
// does not count either way (skipped, neutral): not a failure.
export function tally(jobs) {
  const out = { pass: 0, running: 0, fail: 0, other: 0 };
  for (const j of jobs) out[j.state ?? "other"] = (out[j.state ?? "other"] ?? 0) + 1;
  return out;
}

// A failing PR check can belong to an external provider. Keep its link in that case.
function failedCheck(check) {
  const url = check.detailsUrl || check.targetUrl || "";
  const run = /^https:\/\/[^/]+\/[^/]+\/[^/]+\/actions\/runs\/(\d+)(?:\/job\/(\d+))?(?:[/?#]|$)/.exec(url);
  return { state: "fail", url, name: check.workflowName || check.name || check.context || "Check",
    id: run?.[1] ?? null, job: run?.[2] ?? null };
}

// What GitHub said, each part on its own: { prs: { status, data }, merged: { status, data },
// runs: { status, data }, releases: { status, data }, running }. A part that could not be read
// says so (`status: "error"`), because an empty list and a failed request are different
// things: the panel keeps the last good answer of that part (main.js).
// `prs.complete`: the whole list of the open pull requests, not a part of it.
// `running`: a workflow is under way, so it is worth looking again soon.
export async function read(cwd, on) {
  // A part that could not be read keeps its empty shape, and says so.
  const quiet = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, v: null, error: String(e?.message ?? e) }));
  const [pr, merged, run, release] = await Promise.all([
    quiet(json(["pr", "list", "--state", "open", "--limit", String(MOST), "--json", "number,title,headRefName,headRefOid,isDraft,isCrossRepository,url,statusCheckRollup,mergeable,mergeStateStatus"], cwd, on)),
    quiet(json(["pr", "list", "--state", "merged", "--limit", String(MOST), "--json", "number,title,url,headRefName,headRefOid,mergedAt"], cwd, on)),
    quiet(json(["run", "list", "--limit", String(MOST), "--json", "databaseId,headSha,status,conclusion,workflowName,url"], cwd, on)),
    quiet(json(["release", "list", "--limit", String(MOST), "--json", "tagName,isLatest,isPrerelease,isDraft"], cwd, on)),
  ]);
  const [prs, merges, runs, releases] = [pr.v ?? [], merged.v ?? [], run.v ?? [], release.v ?? []];
  const out = { prs: [], merged: [], runs: {}, releases: {}, running: false };
  // The pull requests that were merged: the panel says so, when a branch is one of them.
  for (const p of merges ?? []) out.merged.push({ branch: p.headRefName, oid: p.headRefOid, number: p.number, title: p.title, url: p.url, at: p.mergedAt });
  for (const p of prs ?? []) out.prs.push(prEntry(p));
  for (const r of runs ?? []) {
    const s = state(r.status, r.conclusion);
    if (!s) continue;
    if (s === "running") out.running = true;
    const was = out.runs[r.headSha];
    // The worst run of a commit is the one worth opening.
    if (!was || worse(was.state, s) !== was.state) out.runs[r.headSha] = { state: s, url: r.url, name: r.workflowName, id: r.databaseId };
  }
  for (const r of releases ?? []) out.releases[r.tagName] = { latest: Boolean(r.isLatest), pre: Boolean(r.isPrerelease), draft: Boolean(r.isDraft) };
  const part = (p, data, extra = {}) => p.ok ? { status: "ok", data, ...extra } : { status: "error", error: p.error, data, ...extra };
  return {
    prs: part(pr, out.prs, { complete: pr.ok && out.prs.length < MOST }),
    merged: part(merged, out.merged),
    runs: part(run, out.runs),
    releases: part(release, out.releases),
    running: out.running,
  };
}
