// GitHub for the focused checkout: the pull request, its checks, commits and
// linked issues, plus the three workflows that make work.
//   props { part: "issue" }  gh issue develop: a worktree tied to an issue
//   props { part: "base" }   a worktree started from a chosen ref
//   props { part: "clone" }  gh repo clone into a new space
// No part: the panel (the "github" layout's dock, or an overlay).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, panes, exec, home, appHome, readTextFile, notify, checking, window, openOverlay, knownAgents, spaces, agents } from "herdr";
import { msg, head, tilde, ago, slug, branchName, issueNumber, parseRepo, branchProblem } from "./util.js";
import { parseRefs, batchName, batchPrompt, batchIdentity, canonicalIssues } from "./batch.js";
import { createGit } from "./git-worktree.js";
import { launchAgent, inspectLaunch, resolveWorktree, releaseClaim as releaseClaimRef, LAUNCH } from "./batch-workflow.js";

const PR_FIELDS = "number,title,state,isDraft,url,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,closingIssuesReferences";
const CHECK_FIELDS = "name,state,bucket,link";
const ISSUE_FIELDS = "number,title,state,url";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// A batch of issues is read one by one: a hundred of them would be a hundred
// round trips to GitHub, and nobody works on a hundred issues at once.
const MAX_ISSUES = 20;
// How long a launch may stay "asked for" before the dialog stops waiting for
// Herdr to confirm it. Nothing is started again when the time is up: the claim
// in the repository stays, and a person decides.
const LAUNCH_GRACE = 120_000;
// What the launch state means for the person in front of the dialog.
const AGENT_LABEL = {
  "agent-confirmed": "Agent working",
  "launch-requested": "Launch requested",
  "launch-unknown": "Launch unconfirmed",
};
const LAUNCH_TEXT = {
  "worktree-ready": "the checkout is ready",
  "launch-requested": "the agent was asked for, Herdr has not confirmed it",
  "agent-confirmed": "an agent is working in this checkout",
  "launch-failed": "the launch failed",
  "launch-unknown": "the agent was asked for and nothing confirmed it",
};

async function sh(command, args, cwd, on, timeout) {
  try {
    return await exec(command, args, { cwd, on, ...(timeout ? { timeout } : {}) });
  } catch (e) {
    return { code: -1, stdout: "", stderr: msg(e) };
  }
}
// The timeout belongs to the call: without it a long worktree add hangs forever.
async function git(cwd, args, on, timeout) {
  const r = await sh("git", args, cwd, on, timeout);
  return { ok: r.code === 0, out: (r.stdout || "").trim(), err: (r.stderr || r.stdout || "").trim() };
}
async function gh(cwd, args, on) {
  const r = await sh("gh", args, cwd, on, 60_000);
  const out = (r.stdout || "").trim();
  let json = null;
  if (out) { try { json = JSON.parse(out); } catch {} }
  return { ok: r.code === 0, json, err: (r.stderr || r.stdout || "").trim() };
}

// The repo a folder belongs to: its top, the shared main checkout, its name.
async function repoOf(folder, on) {
  if (!folder) return null;
  const top = await git(folder, ["rev-parse", "--show-toplevel"], on);
  if (!top.ok) return null;
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on);
  const main = common.ok ? (common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out) : top.out;
  const parts = main.split("/");
  return { top: top.out, main, common: common.ok ? common.out : "", name: parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1) };
}

// The host of a repository address: github.com, or the machine that hosts it.
function hostOf(url) {
  const m = /^https?:\/\/([^/]+)/i.exec(String(url || ""));
  return m ? m[1].toLowerCase() : "";
}

// New checkouts land beside the shipped worktree mod's, on the same preference.
async function root(userHome) {
  const raw = await readTextFile(appHome() + "/settings.json");
  const directory = (raw === null ? {} : JSON.parse(raw)).worktrees?.directory || "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  let path = directory.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) path = userHome.replace(/\\/g, "/").replace(/\/$/, "") + path.slice(1);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) throw new Error("worktrees.directory must be absolute or start with ~/.");
  return path.replace(/\/+$/, "");
}

// Local branches, remotes and tags, for the base ref list.
async function refs(cwd, on) {
  const r = await git(cwd, ["for-each-ref", "--format=%(refname)\t%(refname:short)", "refs/heads", "refs/remotes", "refs/tags"], on);
  if (!r.ok) return [];
  return r.out.split("\n").filter(Boolean).map((line) => {
    const cut = line.indexOf("\t");
    const full = line.slice(0, cut), name = line.slice(cut + 1);
    const kind = full.startsWith("refs/heads/") ? "local" : full.startsWith("refs/remotes/") ? "remote" : "tag";
    return { name, kind };
  }).filter((ref) => ref.kind !== "remote" || !ref.name.endsWith("/HEAD"));
}

const BUCKET_COLOR = { pass: "done", fail: "blocked", pending: "working", skipping: "dim", cancel: "dim" };
const MERGE = {
  CLEAN: "ready to merge", DIRTY: "conflicts", BEHIND: "behind base", BLOCKED: "blocked",
  UNSTABLE: "checks failing", UNKNOWN: "GitHub is still checking", DRAFT: "draft",
};
const REVIEW = {
  APPROVED: "approved", REVIEW_REQUIRED: "review required",
  CHANGES_REQUESTED: "changes requested", null: "no reviews yet",
};

export default class Github extends View {
  init(_props, cx) {
    const p = props() || {};
    // The context of init may be held: it outlives the call it came from.
    this.cx = cx;
    this.part = p.part || "panel";
    this.folder = p.folder || null;
    this.on = p.machine || null;
    this.handle = cx.focus_handle();
    this.busy = false;
    this.error = "";
    this.data = null;
    this.token = 0;
    this.refs = [];
    this.issue = null;
    // The batch: the issues of one work session, its agent and what was said of it.
    this.batch = [];
    this.agents = [];
    this.agent = null;
    // The launch state comes from Herdr, not from a flag: it survives a closed dialog.
    // "at" is when this copy asked for the agent, so it knows how long it waits.
    this.launch = { state: "", key: "", at: 0 };
    // The claim of an unconfirmed launch: giving it back is asked for twice.
    this.release = "";
    this.note = "";
    if (this.part === "panel") this.startPanel(cx);
    else this.startDialog(cx);
  }

  // The checkout this copy talks about: where its pane is, else the focused one.
  place() {
    if (this.folder) return { cwd: this.folder, branch: null };
    return panes().find((p) => p.focused) || null;
  }

  close() {
    if (props() && props().overlay) closeOverlay(props().overlay);
  }

  // ---- the panel ----

  startPanel(cx) {
    this.handle.focus();
    if (checking()) return;
    this.refresh();
    // The key is read live, so a branch or folder switch is picked up within seconds;
    // GitHub itself is only asked when that key moves or a minute has passed.
    cx.timer.every(5_000, () => { if (window()?.visible !== false) this.refresh(); });
  }

  async refresh() {
    const cx = this.cx;
    const p = this.place();
    const token = ++this.token;
    if (!p || !p.cwd) {
      this.data = { error: "No focused terminal." };
      return cx.notify();
    }
    const key = p.cwd + "|" + (p.branch || "");
    if (key === this.key && this.data && !this.data.error && Date.now() - (this.data.at || 0) < 60_000) return;
    this.key = key;
    this.loading = true;
    cx.notify();
    try {
      const repo = await repoOf(p.cwd, this.on);
      if (token !== this.token) return;
      if (!repo) {
        this.data = { folder: p.cwd, error: "This folder is not a git repository." };
        this.loading = false;
        return cx.notify();
      }
      const [branch, pr, checks] = await Promise.all([
        git(repo.top, ["rev-parse", "--abbrev-ref", "HEAD"], this.on),
        gh(repo.top, ["pr", "view", "--json", PR_FIELDS], this.on),
        gh(repo.top, ["pr", "checks", "--json", CHECK_FIELDS], this.on),
      ]);
      if (token !== this.token) return;
      const pull = pr.ok && pr.json && pr.json.number ? pr.json : null;
      let ahead = null, behind = null, commits = [];
      if (pull && pull.baseRefName) {
        const range = "origin/" + pull.baseRefName + "...HEAD";
        const [counts, log] = await Promise.all([
          git(repo.top, ["rev-list", "--left-right", "--count", range], this.on),
          git(repo.top, ["log", "--format=%h\t%s", "-8", "origin/" + pull.baseRefName + "..HEAD"], this.on),
        ]);
        if (token !== this.token) return;
        if (counts.ok) [ahead, behind] = counts.out.split(/\s+/).map(Number);
        commits = log.ok ? log.out.split("\n").filter(Boolean).map((line) => {
          const cut = line.indexOf("\t");
          return { oid: line.slice(0, cut), subject: line.slice(cut + 1) };
        }) : [];
      }
      this.data = {
        repo,
        branch: branch.out && branch.out !== "HEAD" ? branch.out : p.branch || "",
        pull, checks: Array.isArray(checks.json) ? checks.json : [],
        ahead, behind, commits,
        gh: pull ? null : head(pr.err),
        at: Date.now(),
      };
      this.error = "";
    } catch (e) {
      this.error = msg(e);
    }
    this.loading = false;
    cx.notify();
  }

  // Open a GitHub page with gh, which knows this machine's browser and auth.
  web(args) {
    const cwd = (this.data && this.data.repo && this.data.repo.top) || this.folder;
    if (cwd) sh("gh", args, cwd, this.on);
  }

  // A dialog over the panel, carrying the checkout it should work on.
  ask(part) {
    const p = this.place();
    const size = { issue: [560, 500], base: [560, 450], clone: [520, 380], batch: [620, 620] }[part];
    openOverlay({
      mod: "github", kind: "dialog", width: size[0], height: size[1],
      props: { part, folder: (p && p.cwd) || this.folder, machine: this.on },
    });
  }

  header(t) {
    const button = (id, glyph, label, action) => div().id(id).size(24).flex_none().flex().items_center().justify_center()
      .rounded(6).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_click(action).child(glyph);
    const d = this.data;
    return h_flex().h(36).px(12).gap(8).flex_none().items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().opacity(0.8).child(svg("mods/github/mark.svg").size(14).text_color(t.foreground)))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground)
        .child(d && d.repo ? d.repo.name + " · " + d.branch : "GitHub"))
      .when(this.loading, (el) => el.child(div().flex_none().text_color(t.dim).frames(SPINNER, 90)))
      .child(button("gh-refresh", "↻", "Refresh", () => { this.data = null; this.refresh(); }))
      .when(Boolean(props() && props().overlay), (el) => el.child(button("gh-close", "✕", "Close", () => this.close())));
  }

  footer(t) {
    const action = (id, part, label) => h_flex().id(id).h(28).px(9).flex_none().items_center().rounded(7)
      .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).on_click(() => this.ask(part)).child(label);
    const d = this.data;
    return h_flex().h(42).px(10).gap(2).flex_none().items_center().border_t(1).border_color(t.border)
      .child(action("gh-new-base", "base", "New worktree"))
      .child(action("gh-new-issue", "issue", "From issue"))
      .child(action("gh-new-batch", "batch", "From issues"))
      .child(action("gh-new-clone", "clone", "Clone repo"))
      .child(div().flex_1())
      .when(Boolean(d && d.at), (el) => el.child(div().pr(6).text_size(10.5).text_color(t.dim).child(ago(d.at))));
  }

  chip(t, text, color) {
    return h_flex().h(18).px(7).rounded(4).bg(t.raised).items_center().text_size(10.5).text_color(color).child(text);
  }

  sections(t, d) {
    const out = [];
    const pull = d.pull;
    if (!pull) {
      out.push(v_flex().gap(4)
        .child(div().text_color(t.muted).child("No pull request for this branch."))
        .when(Boolean(d.branch), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(d.branch)))
        .when(Boolean(d.gh) && !/no pull requests found/i.test(d.gh), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(d.gh))));
    } else {
      const state = pull.isDraft ? "Draft" : pull.state === "OPEN" ? "Open" : pull.state === "MERGED" ? "Merged" : "Closed";
      const tint = pull.state === "MERGED" ? t.done : pull.state === "OPEN" ? t.accent : t.blocked;
      out.push(v_flex().gap(6)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(11).text_color(t.dim).child("#" + pull.number))
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).tooltip(pull.title).child(pull.title))
          .child(div().flex_none().text_size(10.5).text_color(tint).child(state)))
        .child(div().cursor_pointer().text_size(11.5).text_color(t.muted).hover((s) => s.text_color(t.accent))
          .on_click(() => this.web(["pr", "view"])).child((pull.url || "").replace(/^https?:\/\//, "")))
        .child(h_flex().gap(10).text_size(11.5).min_w(0)
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).tooltip(pull.baseRefName + " ← " + pull.headRefName).child(pull.baseRefName + " ← " + pull.headRefName))
          .when(d.ahead !== null, (el) => el.child(div().flex_none().text_color(t.muted).child("↑" + d.ahead + " ↓" + d.behind)))));
      const merge = MERGE[pull.mergeStateStatus] || (pull.mergeStateStatus || "").toLowerCase();
      const review = REVIEW[String(pull.reviewDecision)] || (pull.reviewDecision || "").toLowerCase();
      const bad = pull.mergeStateStatus === "DIRTY" || pull.mergeable === "CONFLICTING" || pull.reviewDecision === "CHANGES_REQUESTED";
      out.push(h_flex().gap(6).flex_wrap()
        .when(Boolean(merge), (el) => el.child(this.chip(t, merge, bad ? t.blocked : pull.mergeStateStatus === "CLEAN" ? t.done : t.muted)))
        .when(Boolean(review), (el) => el.child(this.chip(t, review, pull.reviewDecision === "APPROVED" ? t.done : pull.reviewDecision === "CHANGES_REQUESTED" ? t.blocked : t.muted)))
        .when(pull.mergeable === "UNKNOWN", (el) => el.child(this.chip(t, "mergeability unknown", t.dim))));
      for (const issue of (pull.closingIssuesReferences || []).slice(0, 4)) {
        out.push(h_flex().id("gh-issue-" + issue.number).gap(8).items_center().cursor_pointer()
          .rounded(6).px(4).py(2).hover((s) => s.bg(t.hover))
          .on_click(() => this.web(["issue", "view", String(issue.number)]))
          .child(div().flex_none().text_size(11).text_color(t.dim).child("#" + issue.number))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(issue.title || "")));
      }
    }
    if (d.checks.length) {
      const count = (bucket) => d.checks.filter((c) => c.bucket === bucket).length;
      const words = [["pass", "passed"], ["fail", "failed"], ["pending", "running"], ["skipping", "skipped"], ["cancel", "cancelled"]]
        .filter((row) => count(row[0]) > 0)
        .map((row) => count(row[0]) + " " + row[1])
        .join(" · ");
      out.push(v_flex().gap(5)
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(11).text_color(t.dim).child("CHECKS"))
          .child(div().text_size(11.5).text_color(count("fail") ? t.blocked : count("pending") ? t.working : t.done).child(words)))
        .children(d.checks.slice(0, 12).map((check) => h_flex().id("gh-check-" + check.name).gap(8).items_center().rounded(6).px(4).py(2)
          .child(div().size(6).flex_none().rounded(3).bg(t[BUCKET_COLOR[check.bucket] || "dim"]))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(check.name))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(check.bucket || check.state)))));
    }
    if (d.commits.length) {
      out.push(v_flex().gap(5)
        .child(div().text_size(11).text_color(t.dim).child("COMMITS · " + d.commits.length + (d.commits.length === 8 ? "+" : "")))
        .children(d.commits.map((commit) => h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(11).text_color(t.accent).child(commit.oid))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(commit.subject).child(commit.subject)))));
    }
    return out;
  }

  renderPanel(t) {
    const d = this.data;
    return v_flex().id("github-panel").size_full().bg(t.surface).text_size(12.5)
      .child(this.header(t))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("gh-body").size_full().overflow_y_scroll().p(12).gap(12)
          .when(!d, (el) => el.child(div().text_color(t.dim).child(this.loading ? "Reading GitHub…" : "…")))
          .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
          .when(Boolean(d && d.error), (el) => el.child(div().text_color(t.muted).child(d.error)))
          .children(d && !d.error ? this.sections(t, d) : []))
        .child(Scrollbar.vertical("gh-body").absolute().inset_0()))
      .child(this.footer(t));
  }

  // ---- the dialogs ----

  startDialog(cx) {
    this.handle.focus();
    const labels = {
      issue: ["issue number or URL", "base ref (default branch)"],
      base: ["branch name", "base ref (HEAD)"],
      clone: ["owner/repo, HTTPS or SSH URL", "clone into"],
      batch: ["issue numbers or URLs", "base ref (default branch)"],
    }[this.part];
    this.first = InputState.new({ placeholder: labels[0] });
    this.second = InputState.new({ placeholder: labels[1] });
    // The issue dialog names the branch from the title, and lets it be changed.
    this.third = this.part === "issue" ? InputState.new({ placeholder: "branch name (from the title)" }) : null;
    for (const input of [this.first, this.second, this.third].filter(Boolean)) {
      input.on("change", () => { this.error = ""; cx.notify(); });
      input.on("submit", () => this.onEnter());
    }
    cx.timer.after(60, () => this.first.focus());
    if (checking()) return;
    cx.spawn(async () => {
      try {
        this.userHome = this.on ? await remoteHome(this.on) : home();
        if (this.part !== "clone") this.root = await root(this.userHome);
        this.folder = this.folder || (panes().find((p) => p.focused) || {}).cwd || null;
        this.repo = await repoOf(this.folder, this.on);
        if (this.part === "clone") {
          if (!this.second.value()) this.second.set_value(this.userHome + "/Developer");
        } else if (!this.repo) {
          this.error = "This folder is not a git repository: open one first.";
        } else if (this.part === "issue") {
          const info = await gh(this.repo.top, ["repo", "view", "--json", "defaultBranchRef"], this.on);
          this.second.set_value((info.json && info.json.defaultBranchRef && info.json.defaultBranchRef.name) || "main");
        } else if (this.part === "batch") {
          const info = await gh(this.repo.top, ["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], this.on);
          const json = info.json || {};
          this.owner = json.nameWithOwner || "";
          this.repoUrl = (json.url || "").replace(/\/+$/, "");
          // The batch's own repository: the host and the owner/repo its URLs must carry.
          this.repoHost = hostOf(this.repoUrl);
          const parts = (this.owner || "").split("/");
          this.repoOwner = parts.length > 1 ? parts.slice(0, -1).join("/") : parts[0] || "";
          this.repoName = parts.length > 1 ? parts.at(-1) : "";
          this.second.set_value((json.defaultBranchRef && json.defaultBranchRef.name) || "main");
          await this.loadAgents();
        } else {
          this.second.set_value("HEAD");
          this.refs = await refs(this.repo.top, this.on);
        }
      } catch (e) { this.error = msg(e); }
      cx.notify();
    });
  }

  value(input) {
    return (input && input.value ? input.value() : "").trim();
  }

  // The branch the dialog will make, and where it lands unless the person edits it.
  branch() {
    if (this.part === "clone") return "";
    if (this.part === "issue") return this.value(this.third) || (this.issue ? branchName(this.issue) : "");
    return this.value(this.first);
  }

  path(branch) {
    return this.root + "/" + this.repo.name + "/" + slug(branch);
  }

  async submit() {
    if (this.busy || checking()) return;
    this.busy = true;
    this.error = "";
    this.cx.notify();
    try {
      if (this.part === "clone") await this.clone();
      else if (this.part === "issue") await this.fromIssue();
      else await this.fromBase();
    } catch (e) { this.error = msg(e); }
    this.busy = false;
    this.cx.notify();
  }

  // Checkout made: a space on it, and the dialog goes away.
  async done(path, branch, body) {
    run("space.new", { folder: path, machine: this.on || "" });
    notify({ title: branch + " ready", body, level: "success" });
    this.close();
  }

  async fromBase() {
    if (!this.repo) throw new Error("This folder is not a git repository: open one first.");
    const branch = this.value(this.first);
    // The field shows the name that git is asked about: what is checked and
    // what is made are the same string.
    this.first.set_value(branch);
    const problem = await branchProblem(exec, branch, this.repo.top, this.on);
    if (problem) throw new Error(problem);
    const base = this.value(this.second) || "HEAD";
    const exists = await git(this.repo.top, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], this.on);
    if (!exists.ok) {
      const commit = await git(this.repo.top, ["rev-parse", "--verify", "--quiet", base + "^{commit}"], this.on);
      if (!commit.ok) throw new Error(base + " is not a commit here. Run git fetch, then pick another ref.");
    }
    const path = this.path(branch);
    const args = exists.ok ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, base];
    const made = await git(this.repo.top, args, this.on, 600_000);
    if (!made.ok) throw new Error(head(made.err) || "git worktree add failed.");
    // gh issue develop made the branch; here git did, and the space follows it.
    run("space.new", { folder: path, machine: this.on || "" });
    notify({ title: branch + " ready", body: "A new space in " + tilde(path, this.userHome) + (exists.ok ? "." : " from " + base + "."), level: "success" });
    this.close();
  }

  async fromIssue() {
    if (!this.repo) throw new Error("This folder is not a git repository: open one first.");
    const number = issueNumber(this.value(this.first));
    if (!number) throw new Error("Type an issue number or its GitHub URL.");
    const branch = this.branch();
    if (!branch) throw new Error("Press Enter on the issue first: it suggests the branch name.");
    this.third.set_value(branch);
    const problem = await branchProblem(exec, branch, this.repo.top, this.on);
    if (problem) throw new Error(problem);
    const path = this.path(branch);
    const base = this.value(this.second);
    const exists = await git(this.repo.top, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch], this.on);
    if (exists.ok) throw new Error(branch + " already exists here: open it as a worktree instead.");
    const args = ["issue", "develop", String(number), "--name", branch, "--worktree", path, "--checkout"];
    if (base) args.push("--base", base);
    // GitHub makes the linked branch itself: a failure may still have created one.
    const made = await sh("gh", args, this.repo.top, this.on, 600_000);
    if (made.code !== 0) {
      const hint = /already exists|linked branch/i.test(made.stderr || "") ? " The issue's Development section on GitHub shows what exists." : "";
      throw new Error((head(made.stderr || made.stdout) || "gh issue develop failed.") + hint);
    }
    await this.done(path, branch, "Linked to #" + number + " in its Development section.");
  }

  async clone() {
    const raw = this.value(this.first);
    if (!raw) throw new Error("Type a repository: owner/repo, an HTTPS or an SSH URL.");
    // owner/repo, https://host/owner/repo(.git), git@host:owner/repo(.git).
    const repo = parseRepo(raw);
    if (!repo) throw new Error("That does not look like a repository: owner/repo, an HTTPS or an SSH URL.");
    const host = repo.host, ownerRepo = repo.ownerRepo, name = repo.name;
    // owner/repo is shorthand on github.com; any other host keeps its name.
    const base = this.value(this.second).replace(/\/+$/, "") || this.userHome + "/Developer";
    const dir = base.endsWith("/" + name) ? base : base + "/" + name;
    if ((await git("/", ["-C", dir, "rev-parse", "--show-toplevel"], this.on)).ok) {
      run("space.new", { folder: dir, machine: this.on || "" });
      notify({ title: name + " opened", body: "That folder already holds a repository.", level: "info" });
      return this.close();
    }
    const parent = dir.split("/").slice(0, -1).join("/") || "/";
    await sh("mkdir", ["-p", parent], null, this.on);
    const target = host === "github.com" ? ownerRepo : host + "/" + ownerRepo;
    const made = await sh("gh", ["repo", "clone", target, dir], parent, this.on, 600_000);
    if (made.code !== 0) throw new Error(head(made.stderr || made.stdout) || "gh repo clone failed.");
    await this.done(dir, name, "Cloned into " + tilde(dir, this.userHome) + ".");
  }

  // Issue: the first Enter reads the title, the next one creates.
  onEnter() {
    if (this.busy) return;
    if (this.part === "issue" && !this.issue) this.cx.spawn(() => this.readIssue());
    else if (this.part === "batch") this.cx.spawn(async (cx) => this.addIssues(cx));
    else this.submit();
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (e.key !== "enter") return;
    cx.stop_propagation();
    this.onEnter();
  }

  async readIssue() {
    const number = issueNumber(this.value(this.first));
    if (!number || !this.repo) return;
    const r = await gh(this.repo.top, ["issue", "view", String(number), "--json", ISSUE_FIELDS], this.on);
    if (!r.ok || !r.json) {
      this.issue = null;
      this.error = head(r.err) || "Could not read that issue.";
    } else {
      this.issue = r.json;
      this.error = "";
      if (!this.value(this.third)) this.third.set_value(branchName(r.json));
      if (r.json.state === "CLOSED") this.error = "#" + number + " is closed: gh issue develop still works, but pick that deliberately.";
    }
    this.cx.notify();
  }

  // ---- the batch: several issues, one checkout, one agent ----

  // The agents that can be started here. A failed check is an error, not an empty list.
  async loadAgents() {
    try {
      const list = await knownAgents({ on: this.on });
      this.agents = list.filter((a) => a.installed);
      if (!this.agents.length) this.error = "No agent is installed on " + (this.on || "this machine") + ".";
      else if (!this.agent) this.agent = this.agents[0];
    } catch (e) {
      this.agents = [];
      this.error = "Could not ask which agents are installed: " + msg(e);
    }
    this.cx.notify();
  }

  // The issues in the field join the batch. Every token is answered: the ones that
  // are not issues of this repository, and the ones that could not be read, stay
  // in the field instead of being dropped without a word.
  async addIssues(cx) {
    // One batch is built by one dialog: two Enter presses must not add the same
    // issue twice.
    if (this.adding) return;
    this.adding = true;
    try {
      if (!this.repo) {
        this.error = "This folder is not a git repository: open one first.";
        return;
      }
      const parsed = parseRefs(this.value(this.first), { host: this.repoHost, owner: this.repoOwner, repo: this.repoName });
      if (this.batch.length + parsed.refs.length > MAX_ISSUES) {
        this.error = "A batch is at most " + MAX_ISSUES + " issues.";
        return;
      }
      const problems = [];
      const left = [];
      for (const bad of parsed.invalid) {
        problems.push(bad.token + ": " + bad.reason);
        left.push(bad.token);
      }
      for (const ref of parsed.refs) {
        if (this.batch.some((i) => i.number === ref.number)) {
          problems.push("#" + ref.number + " is already in the batch.");
          continue;
        }
        // The issue is asked for by name: the repository is named, so the answer
        // is about this repository and not about whatever the checkout is.
        const r = await gh(this.repo.top, ["issue", "view", String(ref.number), "--repo", this.owner, "--json", ISSUE_FIELDS], this.on);
        if (!r.ok || !r.json) {
          problems.push("#" + ref.number + ": " + (head(r.err) || "could not read the issue."));
          left.push(ref.token);
          continue;
        }
        // The answer is about the issue that was asked for, in this repository.
        if (r.json.number !== ref.number || !this.issueOfThisRepo(r.json)) {
          problems.push("#" + ref.number + ": GitHub answered with something else.");
          left.push(ref.token);
          continue;
        }
        this.batch.push({ number: r.json.number, title: r.json.title || "", url: r.json.url || "", state: r.json.state || "" });
      }
      if (!parsed.refs.length && !parsed.invalid.length) this.error = "Type an issue number or its GitHub URL.";
      else this.error = problems.join(" · ");
      // What did not make it stays in the field, so nothing is lost.
      this.first.set_value(left.join(" "));
    } finally {
      this.adding = false;
      cx.notify();
    }
  }

  // Whether an issue GitHub answered with belongs to this repository: its own
  // address, and its own issue number. A pull request is not an issue.
  issueOfThisRepo(issue) {
    const url = String(issue?.url || "");
    const own = this.repoUrl + "/issues/";
    if (!this.repoUrl || !url.startsWith(own)) return false;
    const number = Number(url.slice(own.length));
    return Number.isSafeInteger(number) && number === issue.number;
  }

  // The batch's plan: which checkout it belongs in, and who works in it. The
  // identity is the repository and the canonical set of issues, so the same batch
  // always names the same checkout, and two batches of two repositories never
  // share one. The identity is a hash of all that, and git makes the hash: a
  // moment, not a click.
  async batchPlan(numbers) {
    const git = createGit(exec, this.on);
    const identity = await batchIdentity({
      host: this.repoHost || "", owner: this.repoOwner || "", repo: this.repoName || "",
    }, numbers, async (text) => {
      const hashed = await git.hashText(this.repo.top, text);
      if (hashed.status !== "ok") throw new Error(hashed.error);
      return hashed.hash;
    });
    const branch = identity.branch;
    return {
      identity, id: identity.id, branch, path: this.path(branch),
      repoTop: this.repo.top,
      commonDir: this.repo.common || "",
      base: this.value(this.second) || "HEAD",
      machine: this.on || "",
      // The tab is named after the issues and the digest of the batch: the name
      // is what Herdr shows, and it has to tell this batch from another one.
      tab: batchName(numbers, identity.id),
      argv: this.agent ? this.agent.run : [],
      task: batchPrompt(this.owner, this.repoUrl, numbers),
      timeout: 600_000,
    };
  }

  // The plan of the issues that are in the dialog. It is made once for a set of
  // issues and kept, because the identity of a batch is a hash of it: the
  // dialog draws the branch as soon as the hash is there.
  planFor(cx, numbers) {
    const key = numbers.join(",");
    if (this.planKey === key) return this.plan;
    if (this.planWait === key) return null;
    // Another set of issues is another batch: what was known about the old one
    // says nothing about this one, and its claim is not this one's claim.
    if (this.planKey) {
      this.plan = null;
      this.planKey = "";
      this.launch = { state: "", key: "", at: 0 };
      this.release = "";
    }
    this.planWait = key;
    cx.spawn(async (cx) => {
      let plan = null;
      try { plan = await this.batchPlan(numbers); } catch (e) { this.error = msg(e); }
      if (this.planWait !== key) return;
      this.plan = plan; this.planKey = key; this.planWait = null;
      cx.notify();
    });
    return null;
  }

  // What Herdr knows right now: its spaces, its agents, and how to ask for one.
  herdrState() {
    return {
      spaces: () => spaces() || [],
      agents: () => agents() || [],
      run: (name, args) => run(name, args),
    };
  }

  // One checkout for the whole batch, and one agent in it. A checkout that is
  // already there is reused, so a retry after a failed launch does not make a
  // second one. A checkout that belongs to something else stops the flow.
  async createBatch(cx, withAgent) {
    if (!this.repo) throw new Error("This folder is not a git repository: open one first.");
    // The batch's checkout must belong to a known repository: a common
    // directory that could not be read is not an absent one.
    if (!this.repo.common) throw new Error("Could not read which repository this checkout belongs to.");
    if (!this.batch.length) throw new Error("Add at least one issue to the batch.");
    // The task names the repository and every issue by its URL: both come from GitHub.
    if (!this.owner || !this.repoUrl) throw new Error("Could not read the repository's address from GitHub.");
    const numbers = canonicalIssues(this.batch.map((i) => i.number));
    const git = createGit(exec, this.on);
    const plan = await this.batchPlan(numbers);
    const problem = await branchProblem(exec, plan.branch, this.repo.top, this.on);
    if (problem) throw new Error(problem);
    const made = await resolveWorktree(git, plan);
    if (made.status !== "ok") throw new Error(made.error);
    this.launch.state = LAUNCH.READY;
    if (!withAgent) {
      // Only the checkout: the space of a batch belongs to its agent, and a space
      // without the batch's tab would look like a launch that never finished.
      notify({ title: plan.branch + " ready", body: "The checkout of " + batchName(numbers) + " is ready.", level: "success" });
      this.close();
      return;
    }
    if (!this.agent) throw new Error("Choose an agent to start.");
    // The launch state comes from Herdr, not from a flag: a dialog that was closed
    // and opened again still knows that an agent is already there.
    const state = await launchAgent(this.herdrState(), plan, git);
    this.launch.state = state.state;
    this.launch.at = state.state === LAUNCH.REQUESTED ? Date.now() : 0;
    if (state.state === LAUNCH.FAILED) throw new Error(state.error || "Herdr did not take the launch.");
    if (state.state === LAUNCH.CONFIRMED) {
      this.note = "An agent is already working in " + tilde(plan.path, this.userHome) + ".";
      return;
    }
    if (state.state === LAUNCH.REQUESTED) {
      this.note = batchName(numbers) + ": the agent was asked for, Herdr has not confirmed it yet. The claim is kept in the repository, so it is not asked for twice.";
      return;
    }
    // Nothing confirmed the launch. The claim stays: it is what keeps a second
    // agent from being started. It is only given back when a person says that
    // Herdr is not working on the launch and no agent was made - and then only
    // the claim that is still there, compared and swapped like any other ref.
    this.release = "ask";
    this.note = "The agent was asked for and nothing confirmed it. The claim stays: it is what keeps a second agent from being started. Look at Herdr - if the tab of the batch is there, close it there first, then the claim can be given back by hand.";
  }

  // Give the claim of the launch back: the person says that Herdr is not
  // working on it and no agent was made. The ref is removed only when it still
  // holds what it held when the person said so.
  async releaseClaim(cx) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const plan = this.plan;
        if (!plan) throw new Error("The batch is not ready yet.");
        // The claim belongs to one batch: the claim of another one is not given
        // back by this button.
        if (!this.launch.key || plan.identity.key !== this.launch.key) {
          throw new Error("The batch changed: the claim of another batch is not given back.");
        }
        const git = createGit(exec, this.on);
        // Herdr is asked once more, right now, and the workflow decides whether
        // the claim may be given back: an agent that started while the person
        // was looking, or a tab of the batch without an agent in it, keeps it.
        const given = await releaseClaimRef(this.herdrState(), git, plan);
        if (given.status !== "ok") throw new Error(given.error);
        this.launch.state = LAUNCH.READY;
        this.launch.at = 0;
        this.release = "";
        this.note = "The claim is gone: a second agent may start now. Look at Herdr before you press Start agent again.";
      } catch (e) {
        this.error = msg(e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  async submitBatch(cx, withAgent) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    this.note = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try { await this.createBatch(cx, withAgent); }
      catch (e) { this.error = msg(e); }
      this.busy = false;
      cx.notify();
    });
  }

  // One issue of the batch: its number, title, state and URL, and the way out of it.
  batchRow(t, issue) {
    return v_flex().id("gh-batch-" + issue.number).gap(1).rounded(6).px(6).py(4).bg(t.raised)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_none().text_size(11).text_color(t.dim).child("#" + issue.number))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(issue.title))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(issue.state))
        .child(div().id("gh-batch-remove-" + issue.number).flex_none().cursor_pointer().text_size(11).text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click((e, cx) => { this.batch = this.batch.filter((i) => i.number !== issue.number); cx.notify(); })
          .child("✕")))
      .child(div().pl(2).text_size(10.5).text_color(t.dim).child(issue.url));
  }

  // One agent to start, the chosen one marked.
  agentRow(t, agent) {
    const chosen = this.agent && this.agent.key === agent.key;
    return h_flex().id("gh-agent-" + agent.key).h(22).px(6).gap(8).items_center().rounded(5).text_size(11.5)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .when(chosen, (el) => el.bg(t.selected))
      .on_click((e, cx) => { this.agent = agent; this.error = ""; cx.notify(); })
      .child(div().flex_none().text_color(chosen ? t.foreground : t.dim).child(agent.key))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(agent.name));
  }

  renderBatch(cx, t) {
    const numbers = canonicalIssues(this.batch.map((i) => i.number));
    const plan = numbers.length && this.repo ? this.planFor(cx, numbers) : null;
    // The launch state is Herdr's: a dialog that was closed and opened again
    // still knows that an agent is already working in the checkout.
    if (plan) {
      if (plan.identity.key !== this.launch.key) this.launch = { state: "", key: plan.identity.key, at: 0 };
      try {
        const seen = inspectLaunch(this.herdrState(), plan);
        // An agent in the batch's tab is the answer, whatever else happened.
        if (seen.state === LAUNCH.CONFIRMED) {
          this.launch.state = seen.state;
          this.launch.at = 0;
        } else if (this.launch.state === LAUNCH.REQUESTED && Date.now() - this.launch.at < LAUNCH_GRACE) {
          // The agent was asked for a moment ago: Herdr may still be making it.
        } else if (seen.state || this.launch.state === LAUNCH.REQUESTED) {
          // The tab of the batch is there and no agent is in it, or nobody
          // confirmed the launch in time. Nothing is started again: a person
          // decides whether the claim is given back.
          this.launch.state = LAUNCH.UNKNOWN;
        }
      } catch (e) {
        // Herdr could not be asked; the last known state stays.
      }
    }
    const state = this.launch.state;
    const branch = plan ? plan.branch : "";
    const path = branch && this.root ? tilde(this.path(branch), this.userHome) : "";
    const button = (id, label, action, off) => h_flex().id(id).h(30).px(11).flex_none().items_center().rounded(7).text_size(12)
      .bg(off ? t.raised : t.solid).text_color(off ? t.dim : t.solid_foreground)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((e, cx) => { if (!off) action(cx); })
      .child(label);
    return v_flex().id("gh-batch").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(16).gap(10).bg(t.popover).text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child("One agent for a batch of issues"))
      .child(div().text_size(12).text_color(t.muted).child("The whole batch gets one checkout and one agent. The agent fetches the issues itself."))
      .child(this.field(t, this.first, "Issues", "↵ adds them to the batch"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scroll().gap(6)
        .when(!this.batch.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No issue in the batch yet.")))
        .children(this.batch.map((issue) => this.batchRow(t, issue))))
      .child(this.field(t, this.second, "Base ref", "local branch, remote branch or tag"))
      .child(div().text_size(11).text_color(t.dim).child(branch ? "branch " + branch + (path ? " · worktree " + path : "") : "the branch is named after the issues"))
      .when(Boolean(state), (el) => el.child(div().text_size(11).text_color(t.dim).child(LAUNCH_TEXT[state] || state)))
      // An unconfirmed launch: the claim is given back only when the person
      // says that Herdr is not working on it and no agent was made.
      .when(state === LAUNCH.UNKNOWN, (el) => el.child(this.release === "ask"
        ? v_flex().gap(4).rounded(6).border(1).border_color(t.dim).p(8)
          .child(div().text_size(11.5).text_color(t.foreground).child("Give the claim back?"))
          .child(div().text_size(11).text_color(t.dim).child("Only when Herdr shows nothing of this batch: an agent in the tab of the batch, or the tab itself, keeps the claim. Git cannot ask Herdr at the same moment, so a launch that is being processed right now may not be seen - and a second agent may start."))
          .child(h_flex().gap(8)
            .child(button("gh-batch-release-yes", "Give it back", (cx) => this.releaseClaim(cx), this.busy))
            .child(button("gh-batch-release-no", "Keep it", (cx) => { this.release = ""; cx.notify(); }, false)))
        : button("gh-batch-release", "Give the claim back", (cx) => { this.release = "ask"; cx.notify(); }, false)))
      .child(v_flex().gap(2)
        .child(div().text_size(11).text_color(t.dim).child("AGENT"))
        .when(!this.agents.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No installed agent was found.")))
        .children(this.agents.map((agent) => this.agentRow(t, agent))))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .when(Boolean(this.note), (el) => el.child(div().text_size(12).text_color(t.done).child(this.note)))
      .child(h_flex().justify_end().gap(8).text_size(11).text_color(t.dim)
        .when(this.busy, (el) => el.child(div().frames(SPINNER, 90)))
        .child(button("gh-batch-checkout", "Create worktree", (cx) => this.submitBatch(cx, false), !numbers.length))
        // The button stays enabled while the launch is not confirmed: the claim
        // in the repository is what keeps a second agent from being started.
        .child(button("gh-batch-agent", AGENT_LABEL[state] || "Start agent", (cx) => this.submitBatch(cx, true),
          !numbers.length || !this.agent || !plan || state === LAUNCH.CONFIRMED))
        .child(div().child("↵ adds an issue · esc cancel")));
  }

  field(t, input, label, hint) {
    return v_flex().gap(4)
      .child(h_flex().gap(6)
        .child(div().text_size(11).text_color(t.dim).child(label))
        .when(Boolean(hint), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).opacity(0.7).child(hint))))
      .child(Input.new(input).h(32).px(10).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground));
  }

  renderDialog(cx, t) {
    if (this.part === "batch") return this.renderBatch(cx, t);
    const title = { issue: "Worktree from GitHub issue", base: "New worktree", clone: "Workspace from GitHub" }[this.part];
    const detail = {
      issue: "gh issue develop makes the branch, links it to the issue and checks it out.",
      base: "A new branch from the ref below, checked out as a space. An existing branch is opened, not rebased.",
      clone: "gh repo clone, then a space there. A folder that already holds the repository opens as it is.",
    }[this.part];
    const go = this.part === "clone" ? "clone" : "create";
    const path = this.part !== "clone" && this.repo && this.root && this.branch() ? tilde(this.path(this.branch()), this.userHome) : "";
    return v_flex().id("gh-dialog").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(16).gap(10).bg(t.popover).text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(title))
      .child(div().text_size(12).text_color(t.muted).child(detail))
      .when(Boolean(this.issue), (el) => el.child(h_flex().gap(8).items_center()
        .child(div().flex_none().text_size(11).text_color(t.dim).child("#" + this.issue.number))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.issue.title))
        .child(div().flex_none().text_size(10.5).text_color(t.muted).child(this.issue.state))))
      .child(this.field(t, this.first, { issue: "Issue", base: "Branch", clone: "Repository" }[this.part],
        this.part === "issue" ? "↵ reads the title, then the branch name is suggested" : this.part === "clone" ? "as gh names it" : ""))
      .child(this.field(t, this.second, this.part === "clone" ? "Folder" : "Base ref",
        this.part === "clone" ? this.userHome + "/Developer" : "local branch, remote branch or tag"))
      .when(this.part === "issue", (el) => el.child(this.field(t, this.third, "Branch", path ? "worktree " + path : "suggested from the title")))
      .when(Boolean(path) && this.part !== "issue", (el) => el.child(div().text_size(11).text_color(t.dim).child("worktree " + path)))
      .when(this.part === "base" && this.refs.length > 0, (el) => el.child(
        v_flex().gap(2).max_h(112).overflow_y_scroll()
          .children(this.refs.slice(0, 60).map((ref) => h_flex().id("gh-ref-" + ref.name).h(22).px(6).gap(8).items_center().rounded(5)
            .text_size(11.5).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click(() => { this.second.set_value(ref.name); this.error = ""; })
            .child(div().flex_none().w(48).text_color(t.dim).child(ref.kind))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(ref.name))))))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8).text_size(11).text_color(t.dim)
        .when(this.busy, (el) => el.child(div().frames(SPINNER, 90)))
        .child(div().child(this.busy ? "working…" : "↵ " + go + " · esc cancel")));
  }

  render(cx) {
    const t = theme();
    if (this.part === "panel") return this.renderPanel(t);
    return this.renderDialog(cx, t);
  }
}

async function remoteHome(on) {
  let r = await sh("sh", ["-c", 'printf %s "$HOME"'], null, on);
  if (!r.stdout || !r.stdout.trim()) r = await sh("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], null, on);
  if (r.code !== 0 || !r.stdout.trim()) throw new Error("Could not find the home folder on that machine.");
  return r.stdout.trim().replace(/\\/g, "/");
}
