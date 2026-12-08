// The Over9k To-do panel: project tabs, due dates, a completed section and a
// Markdown list per repository. The panel and the local todo.mjs CLI use one
// store (store.mjs), so every mutation is locked and atomically replaced.
// Repository identity is the canonical Git common directory: worktrees share a
// list, while two repositories with the same name get different files. The
// panel reads and mutates only through todo.mjs; it never edits project files.
// Log, Sync, setup hints and provider hooks are deliberately absent.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { runningIn, agentName, taskPrompt, sendToAgent, launchAgent } from "./agent-target.js";
import { takeDue, dueWords, doneWords, overdue, dateSuggestions, dueEditArgs } from "./date.js";
import { theme, appHome, watchFolder, knownAgents, run, notify, hc, agents, spaces, focused, shared, panes, checking, exec, home } from "herdr";

const multi = (e) => Boolean(e?.modifiers && (e.modifiers.shift || e.modifiers.platform || e.modifiers.control));
// over9k's project colours: the same project, the same colour.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
function hue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)) >>> 0;
  const keys = Object.keys(MARK);
  return MARK[keys[h % keys.length]];
}

export default class Todos extends View {
  init(_props, cx) {
    this.lists = {}; // canonical identity -> { identity, slug, items, rawHash, folder? }
    this.here = null;
    this.hereFolder = null;
    this.hereFrom = null;
    this.hereError = null;
    this.error = null;
    this.malformed = [];
    this.dataDir = null;
    this.cli = `${appHome().replace(/\\/g, "/")}/mods/over9k-todos/todo.mjs`;
    this.cliOk = false;
    this.refreshing = null;
    this.agentsRefreshing = null;
    this.runningAgents = [];
    this.folderIdentities = new Map();
    this.identityTtlMs = 5 * 60 * 1000;
    try { this.mode = localStorage.getItem("todos.mode") === "all" ? "all" : "here"; } catch { this.mode = "here"; }
    this.filter = null;
    this.editing = null; // { identity, id, text }
    this.savingEdit = false;
    this.hover = null;
    this.input = InputState.new({ placeholder: "Add a to-do (#project @when)" });
    this.typed = "";
    this.sugAt = 0;
    this.sugOff = null; // the text Esc hid suggestions for
    this.input.on("change", (_e, cx) => { this.typed = this.input.value(); this.sugAt = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => { if (this.sugs?.length) this.accept(cx); else this.add(this.input.value(), cx); });
    this.editInput = InputState.new({});
    this.editInput.on("submit", (_e, cx) => this.saveEdit(cx));
    this.editInput.on("blur", (_e, cx) => this.saveEdit(cx));
    this.startFor = null;
    this.agentChoices = [];
    this.sel = new Map();
    this.anchor = null;
    if (checking()) return;

    cx.spawn(async (cx) => {
      const version = await exec(this.cli, ["--version"], { timeout: 5000 }).catch(() => null);
      this.cliOk = version?.code === 0;
      if (!this.cliOk) this.error = `The local task command is unavailable: ${this.cli}`;
      this.findHere(cx);
      await this.refresh(cx);
      await this.refreshAgents(cx);
      for (;;) {
        if (this.dataDir) await watchFolder(this.dataDir).catch(() => cx.sleep(3000));
        else await cx.sleep(3000);
        await this.refresh(cx);
      }
    });
    cx.timer.every(1000, (cx) => this.findHere(cx));
    cx.timer.every(2000, (cx) => cx.spawn(async (cx) => this.refreshAgents(cx)));
    cx.timer.every(15000, (cx) => cx.spawn(async (cx) => this.refresh(cx)));
    cx.spawn(async (cx) => {
      this.agentChoices = (await knownAgents().catch(() => [])).filter((agent) => agent.installed);
      cx.notify();
    });
  }

  // The local panel owns no global state. A remote space is named as unsupported
  // rather than reading a host path that the remote agent cannot reach.
  async refresh(cx) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      if (!this.cliOk) return;
      const all = await exec(this.cli, ["list", "--json", "--all"], { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error) }));
      let parsed = null;
      try { parsed = all.code === 0 ? JSON.parse(all.stdout) : null; } catch {}
      if (!parsed) {
        this.error = (all.stderr || "Could not read the To-do store.").trim();
        return;
      }
      this.error = null;
      this.dataDir = parsed.dataDir;
      this.malformed = parsed.malformed ?? [];
      const lists = Object.fromEntries(parsed.projects.map((entry) => [entry.identity, entry]));
      this.here = null;
      if (this.hereFolder) this.hereError = null;
      if (this.hereFolder) {
        const current = await exec(this.cli, ["list", "--json", "--project", this.hereFolder], { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error) }));
        try {
          if (current.code === 0) {
            const answer = JSON.parse(current.stdout);
            this.here = answer;
            this.hereFolder = this.here.folder;
            lists[this.here.identity] = this.here;
          } else this.hereError = (current.stderr || "Could not read this project's list.").trim();
        } catch { this.hereError = "Could not read this project's list."; }
      }
      this.lists = lists;
    })();
    try { await this.refreshing; } finally { this.refreshing = null; }
    if (this.cliOk) await this.refreshFolderIdentities(cx); else this.folderIdentities.clear();
    await this.refreshAgents(cx);
    cx.notify();
  }

  async refreshAgents(cx) {
    if (this.agentsRefreshing) return this.agentsRefreshing;
    const folder = this.hereFolder;
    if (!folder || !this.cliOk) {
      this.runningAgents = [];
      return cx.notify();
    }
    this.agentsRefreshing = (async () => {
      const canonical = new Map();
      const identities = new Map();
      const canonicalize = async (value) => {
        if (canonical.has(value)) return canonical.get(value);
        const result = await exec("realpath", ["-e", value], { timeout: 5000 });
        if (result.code !== 0) throw new Error((result.stderr || `Could not canonicalize ${value}`).trim());
        const path = result.stdout.trim();
        canonical.set(value, path);
        return path;
      };
      const identityOf = async (value) => {
        const path = await canonicalize(value);
        if (identities.has(path)) return identities.get(path);
        const result = await exec(this.cli, ["identity", "--json", "--project", path], { timeout: 5000 });
        if (result.code !== 0) throw new Error((result.stderr || `Could not identify ${path}`).trim());
        const answer = JSON.parse(result.stdout);
        identities.set(path, answer);
        return answer;
      };
      const found = await runningIn(agents(), panes(), spaces(), folder, identityOf, canonicalize).catch(() => []);
      if (folder !== this.hereFolder) return;
      this.runningAgents = found.sort((a, b) => (b.address === this.lastAgent) - (a.address === this.lastAgent));
    })();
    try { await this.agentsRefreshing; } finally { this.agentsRefreshing = null; }
    cx.notify();
  }

  async refreshFolderIdentities(cx) {
    const folders = [...new Set([...spaces().filter((space) => !space.machine).map((space) => (space.folder ?? "").replace(/\/+$/, "")),
      ...Object.keys(shared("projects.names") ?? {}), ...(shared("projects.pinned") ?? []), ...(shared("projects.auto") ?? [])].filter((folder) => folder && folder !== home()))];
    const present = new Set(folders);
    for (const folder of this.folderIdentities.keys()) if (!present.has(folder)) this.folderIdentities.delete(folder);
    const now = Date.now(), ttl = this.identityTtlMs ?? 5 * 60 * 1000;
    const due = folders.filter((folder) => {
      const cached = this.folderIdentities.get(folder);
      return !cached || now - cached.checkedAt >= ttl;
    });
    if (!due.length) return;
    const answers = await Promise.all(due.map(async (folder) => {
      try {
        const result = await exec(this.cli, ["identity", "--json", "--project", folder], { timeout: 5000 });
        if (result.code !== 0) throw new Error(result.stderr);
        const answer = JSON.parse(result.stdout);
        return [folder, { identity: answer.identity, git: answer.git, checkedAt: Date.now() }];
      } catch {
        return [folder, null];
      }
    }));
    for (const [folder, identity] of answers) {
      if (identity) this.folderIdentities.set(folder, identity); else this.folderIdentities.delete(folder);
    }
    cx.notify();
  }

  findHere(cx) {
    const f = focused(), s = spaces().find((x) => x.active);
    if (f?.agent || (f?.terminal && agents().some((a) => a.address === f.terminal))) this.lastAgent = f.agent ?? f.terminal;
    if (s?.machine) {
      const key = `remote:${s.machine}`;
      if (key === this.hereFrom) return;
      this.hereFrom = key;
      this.hereFolder = null;
      this.here = null;
      this.runningAgents = [];
      this.hereError = "To-do is local-only: this space is on another machine, where the installed CLI is not available.";
      return cx.notify();
    }
    const from = (f?.cwd || s?.folder || home()).replace(/\/+$/, "");
    const atHome = from === home().replace(/\/+$/, "");
    if (from === this.hereFrom) return;
    this.hereFrom = from;
    this.hereFolder = atHome ? null : from;
    this.here = null;
    this.runningAgents = [];
    this.hereError = atHome ? "Open a project folder to see its list." : null;
    cx.spawn(async (cx) => this.refresh(cx));
  }

  name(folder) {
    if (folder === home()) return "~";
    return (shared("projects.names") ?? {})[folder] || folder.split("/").pop();
  }
  listName(list) {
    return list?.folder ? this.name(list.folder) : list?.slug || "project";
  }
  color(list, t) {
    return list?.folder === home() ? t?.muted : hue(this.listName(list));
  }

  projectTargets(t) {
    const targets = Object.values(this.lists).map((list) => ({ key: list.slug, name: this.listName(list), color: this.color(list, t), identity: list.identity, rawHash: list.rawHash, folder: list.folder ?? null }));
    const folders = [...new Set([...spaces().filter((space) => !space.machine).map((space) => (space.folder ?? "").replace(/\/+$/, "")),
      ...Object.keys(shared("projects.names") ?? {}), ...(shared("projects.pinned") ?? []), ...(shared("projects.auto") ?? [])].filter((folder) => folder && folder !== home()))];
    for (const folder of folders) {
      const key = folder.split("/").pop(), name = this.name(folder);
      const identity = this.folderIdentities.get(folder)?.identity ?? null;
      if (targets.some((target) => target.folder === folder || (identity && target.identity === identity))) continue;
      targets.push({ key, name, color: this.color({ folder }, t), folder, identity });
    }
    return targets;
  }

  projectMatches(tag) {
    const want = tag.toLowerCase(), known = this.projectTargets();
    const names = (target) => [target.key, target.name].map((name) => name.toLowerCase());
    const exact = known.filter((target) => names(target).includes(want));
    if (exact.length) return exact;
    return known.filter((target) => names(target).some((name) => name.startsWith(want)));
  }

  // "#name" only resolves when one project matches. Two repositories with the
  // same human-readable name are reported as ambiguous, never guessed.
  projectFor(tag) {
    const matches = this.projectMatches(tag);
    return matches.length === 1 ? matches[0] : null;
  }

  itemKey(identity, id) {
    return JSON.stringify([identity, id]);
  }

  // All, or only the project you're in (kept for next time); picks are dropped.
  setMode(mode) {
    this.mode = mode;
    try { localStorage.setItem("todos.mode", mode); } catch {}
    this.unpick();
  }

  // One CLI invocation, one lock, one atomic replacement. The expected hash
  // keeps a click from acting on a list that changed since it was drawn.
  async mutate(command, args, target, cx, extra = []) {
    if (!this.cliOk) {
      notify({ title: "To-do was not changed", body: this.error || "The local task command is unavailable.", level: "warning" });
      return null;
    }
    const argv = [command, "--json"];
    if (target.identity) argv.push("--identity", target.identity);
    else if (target.folder) argv.push("--project", target.folder);
    else return null;
    if (target.rawHash !== undefined) argv.push("--expect", target.rawHash ?? "missing");
    argv.push(...extra, "--", ...args.map(String));
    const result = await exec(this.cli, argv, { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error), stdout: "" }));
    if (result.code !== 0) {
      notify({ title: "To-do was not changed", body: (result.stderr || result.stdout || "The task command failed.").trim(), level: "warning" });
      return null;
    }
    try { return JSON.parse(result.stdout); } catch { return null; }
  }

  // What an agent is told for to-do `x` (or several).
  taskFor(x) {
    const xs = [x].flat();
    // No generic Herdr API proves that an agent's container can execute the
    // host-local CLI, so the prompt never claims that completion is available.
    return taskPrompt(xs);
  }

  // The picked to-dos as they are now (by their text: an agent may have moved them).
  picked() {
    return [...this.sel].map(([key, text]) => {
      try {
        const [identity, id] = JSON.parse(key), list = this.lists[identity], item = list?.items.find((entry) => entry.id === id);
        return item && item.text === text ? { ...item, identity, folder: list.folder ?? null, key } : null;
      } catch { return null; }
    }).filter(Boolean);
  }

  // Shift+click picks every to-do from the last picked one to this one (as
  // shown); Cmd/Meta or Ctrl+click adds or drops one.
  pick(x, e, cx) {
    const key = x.key, order = this.visible ?? [];
    const from = order.findIndex((y) => y.key === this.anchor), to = order.findIndex((y) => y.key === key);
    if (e?.modifiers?.shift && from >= 0 && to >= 0) {
      if (!(e.modifiers.platform || e.modifiers.control)) this.sel.clear();
      order.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((y) => this.sel.set(y.key, y.text));
    } else {
      this.sel.has(key) ? this.sel.delete(key) : this.sel.set(key, x.text);
      this.anchor = key;
    }
    if (!this.sel.size && this.startFor === "sel") this.startFor = null;
    cx.notify();
  }
  unpick() { this.sel.clear(); this.anchor = null; if (this.startFor === "sel") this.startFor = null; }

  // Ticks the picked ones (or unticks them, when they're all ticked already).
  tickPicked(cx) {
    const xs = this.picked(), on = xs.some((x) => !x.done);
    cx.spawn(async (cx) => {
      for (const identity of new Set(xs.map((x) => x.identity))) {
        const target = this.lists[identity];
        if (!target) continue;
        const ids = xs.filter((item) => item.identity === identity && item.done !== on).map((item) => item.id);
        if (ids.length) await this.mutate(on ? "done-many" : "undo-many", ids, { identity, rawHash: target.rawHash }, cx);
      }
      this.unpick();
      await this.refresh(cx);
    });
  }

  deletePicked(cx) {
    const xs = this.picked();
    cx.spawn(async (cx) => {
      for (const identity of new Set(xs.map((x) => x.identity))) {
        const target = this.lists[identity];
        const ids = xs.filter((item) => item.identity === identity).map((item) => item.id);
        if (target && ids.length) await this.mutate("rm-many", ids, { identity, rawHash: target.rawHash }, cx);
      }
      this.unpick();
      await this.refresh(cx);
    });
  }

  async toggle(x, cx) {
    const result = await this.mutate(x.done ? "undo" : "done", [x.id], this.lists[x.identity], cx);
    if (result) await this.refresh(cx);
  }

  async removeOne(x, cx) {
    const result = await this.mutate("rm", [x.id], this.lists[x.identity], cx);
    if (result) await this.refresh(cx);
  }

  async clearDone(xs, cx) {
    for (const identity of new Set(xs.map((x) => x.identity))) {
      const target = this.lists[identity];
      if (target) await this.mutate("clear", [], target, cx);
    }
    await this.refresh(cx);
  }

  async sendTo(a, x) {
    this.startFor = null;
    const xs = [x].flat();
    try {
      const { warning } = await sendToAgent({
        agent: a,
        prompt: this.taskFor(xs),
        send: (address, prompt) => hc(["send", address, prompt]),
        focus: (address) => run("pane.focus", { terminal: address }),
      });
      notify({ title: `Sent to ${agentName(a)}`, body: `${xs.map((y) => y.text).join("\n")}\n\n${warning ?? "The item stays open until it is marked done in the store."}`, level: warning ? "warning" : "info" });
    } catch (error) {
      notify({ title: "Could not send the task", body: error?.message ?? String(error), level: "warning" });
    }
  }

  async startAgent(a, x) {
    this.startFor = null;
    const xs = [x].flat(), folder = this.hereFolder, task = this.taskFor(xs);
    if (!folder || !a?.run) {
      notify({ title: "Could not start the agent", body: "The project folder or agent launch command is missing.", level: "warning" });
      return;
    }
    const first = xs.length > 1 ? `${xs.length} to-dos` : xs[0].text;
    const name = first.length > 28 ? `${first.slice(0, 27)}\u2026` : first;
    try {
      launchAgent({ launch: (args) => run("space.new", args), args: { name: this.name(folder), folder, tab: name, argv: a.run, task, machine: "" } });
      notify({ title: `Started ${a.name}`, body: `${xs.map((y) => y.text).join("\n")}\n\nThe item stays open until it is marked done in the store.`, level: "info" });
    } catch (error) {
      notify({ title: "Could not start the agent", body: error?.message ?? String(error), level: "warning" });
    }
  }

  // Projects to offer after "#": ones with to-dos, open spaces, listed projects.
  projectChoices(t) {
    const hereFirst = (target) => (target.identity === this.here?.identity || target.folder === this.hereFolder ? 0 : 1);
    return this.projectTargets(t).sort((a, b) => hereFirst(a) - hereFirst(b) || a.name.localeCompare(b.name));
  }

  suggestions(value, projects) {
    const last = /(\S*)$/.exec(value)[1];
    if (last.startsWith("#")) {
      const want = last.slice(1).toLowerCase();
      return projects.filter((project) => !want || project.key.toLowerCase().startsWith(want) || project.name.toLowerCase().startsWith(want)).slice(0, 7)
        .map((project) => ({ insert: `#${project.key}`, label: project.name, hint: project.key !== project.name ? project.key : "", color: project.color }));
    }
    return dateSuggestions(value);
  }

  accept(cx) {
    const s = this.sugs?.[this.sugAt];
    if (!s) return;
    const value = this.input.value().replace(/\S*$/, "") + s.insert + " ";
    this.input.set_value(value);
    this.input.set_selected_range?.({ start: value.length, end: value.length });
    this.typed = value;
    this.sugAt = 0;
    cx.notify();
  }

  add(typed, cx) {
    let text = typed.trim();
    if (!text) return;
    let target = this.here ? { ...this.here, folder: this.hereFolder } : this.hereFolder ? { folder: this.hereFolder } : null;
    const tag = /(?:^|\s)#([\w.-]+)/.exec(text);
    if (tag) {
      target = this.projectFor(tag[1]);
      if (!target) {
        notify({ title: "Project is not unique", body: `No single project matches #${tag[1]}.`, level: "warning" });
        return;
      }
      text = (text.slice(0, tag.index) + text.slice(tag.index + tag[0].length)).replace(/\s+/g, " ").trim();
    }
    if (!target) {
      notify({ title: "No project", body: "Open a project folder or use #project.", level: "warning" });
      return;
    }
    const { text: rest, due, matched, error } = takeDue(text);
    if (error) {
      notify({ title: "Invalid due date", body: error, level: "warning" });
      return;
    }
    if (!rest) return;
    cx.spawn(async (cx) => {
      const result = await this.mutate("add", [rest], target, cx, matched ? ["--due", due ?? ""] : []);
      if (result) {
        this.input.set_value("");
        this.typed = "";
        await this.refresh(cx);
      }
    });
  }

  saveEdit(cx) {
    const e = this.editing;
    if (!e || this.savingEdit) return;
    const { text, due, matched, error } = takeDue(this.editInput.value().trim());
    if (error) {
      notify({ title: "Invalid due date", body: error, level: "warning" });
      return;
    }
    if (!text) {
      notify({ title: "A to-do needs text", body: "Use Delete to remove the item.", level: "warning" });
      return;
    }
    const target = this.lists[e.identity];
    if (!target) return;
    const dueArgs = dueEditArgs(matched, due, Boolean(e.due));
    this.savingEdit = true;
    cx.spawn(async (cx) => {
      try {
        const result = await this.mutate("edit", [e.id, text], target, cx, dueArgs);
        if (result) {
          this.editing = null;
          await this.refresh(cx);
        }
      } finally {
        this.savingEdit = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme();
    const hereOk = Boolean(this.here && this.hereFolder);
    const hereIdentity = hereOk ? this.here.identity : null;
    const runningNow = hereOk ? this.runningAgents : [];
    this.filter = this.mode === "here" && hereOk ? hereIdentity : null;
    const all = Object.values(this.lists).flatMap((list) => list.items.map((item, i) => ({ ...item, identity: list.identity, slug: list.slug, folder: list.folder ?? null, list, i, key: this.itemKey(list.identity, item.id) })));
    const open = all.filter((x) => !x.done), doneToday = all.filter((x) => x.done).sort((a, b) => (b.doneOn ?? "").localeCompare(a.doneOn ?? ""));
    const hereOpen = hereOk ? this.here.items.filter((x) => !x.done).length : 0;
    const shown = (items) => items.filter((x) => !this.filter || x.identity === this.filter);
    const dueKey = (x) => (x.due ? x.due.padEnd(16, " ") : "~");
    const list = shown(open).sort((a, b) => (b.identity === hereIdentity) - (a.identity === hereIdentity) || dueKey(a).localeCompare(dueKey(b)) || a.slug.localeCompare(b.slug) || a.i - b.i);
    const done = shown(doneToday);
    this.visible = [...list, ...done.slice(0, this.doneShown ?? 5)];
    const picks = this.picked();
    if (picks.length !== this.sel.size) { this.sel = new Map(picks.map((x) => [x.key, x.text])); if (!picks.length) this.unpick(); }
    this.sugs = this.typed && this.typed !== this.sugOff ? this.suggestions(this.typed, this.projectChoices(t)) : [];
    if (this.sugAt >= this.sugs.length) this.sugAt = 0;

    const chip = (key, label, n, color, on, fn) => h_flex().id(`chip-${key}`).h(20).px(7).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
        .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.raised))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { fn(); this.unpick(); cx.notify(); })
        .child(div().text_color(color ?? (on ? t.foreground : t.muted)).child(label))
        .when(n != null, (el) => el.child(div().text_color(t.dim).child(String(n))));

    const row = (x) => {
      const key = x.key, editing = this.editing?.identity === x.identity && this.editing.id === x.id, c = this.color(x.list, t);
      const on = this.sel.get(key) === x.text, hovered = this.hover === key;
      const meta = x.done ? (x.doneOn ? doneWords(x.doneOn) : "") : x.due ? dueWords(x.due) : "";
      const canAgent = x.identity === hereIdentity && !x.done && (runningNow.length > 0 || this.agentChoices.length > 0);
      return h_flex().id(`todo-${key}`).min_h(30).px(8).gap(8).items_center().rounded(8)
        .when(on, (el) => el.bg(t.accent + "38")).hover((s) => s.bg(on ? t.accent + "38" : t.hover))
        .on_click((e, cx) => { if (multi(e) && !editing && this.filter) this.pick(x, e, cx); })
        .on_hover((on, cx) => { this.hover = on ? key : this.hover === key ? null : this.hover; cx.notify(); })
        .child(div().id(`tick-${key}`).size(14).flex_none().rounded(7).border(1.5).cursor_pointer().border_color(c)
          .when(x.done, (el) => el.bg(c).flex().items_center().justify_center().child(svg("mods/workspace-chrome/check.svg").size(9).text_color(t.background)))
          .on_click((e, cx) => {
            if (multi(e) && this.filter) return;
            this.toggle(x, cx);
          }))
        .child(editing
          ? Input.new(this.editInput).flex_1().h(24).px(6).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground)
          : div().id(`text-${key}`).flex_1().min_w(0).text_size(13).line_height("18px").text_color(x.done ? t.dim : t.foreground).when(x.done, (el) => el.line_through())
            .when(!hovered, (el) => el.truncate()).when(hovered, (el) => el.whitespace_normal().py(5))
            .on_click((e, cx) => { if (e.click_count === 2 && !multi(e)) { this.editing = { identity: x.identity, id: x.id, text: x.text, due: x.due }; this.editInput.set_value(x.text + (x.due ? ` @${x.due}` : "")); this.editInput.focus(); cx.notify(); } })
            .child(x.text))
        .when(Boolean(meta) && !editing && !(hovered && !x.done), (el) => el.child(div().flex_none().text_size(11).text_color(!x.done && overdue(x.due) ? t.ansi1 : t.dim).child(meta)))
        .when(!this.filter && !editing && !(hovered && !x.done), (el) => el.child(div().flex_none().max_w(110).truncate().text_right().text_size(11).text_color(c).child(this.listName(x.list))))
        .when((hovered || this.startFor === key) && !editing && canAgent, (el) => el.child(div().id(`start-${key}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .when(this.startFor === key, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => { this.startFor = this.startFor === key ? null : key; cx.notify(); })
          .child(svg("mods/over9k-todos/bot.svg").size(12).text_color(t.muted))))
        .when(hovered && !editing, (el) => el.child(div().id(`del-${key}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => this.removeOne(x, cx))
          .child(svg("mods/workspace-chrome/x.svg").size(11).text_color(t.muted))));
    };

    const section = (id, label, n, open, toggleFn, right) => h_flex().id(`sec-${id}`).h(26).flex_none().mt(6).px(8).gap(7).items_center()
      .text_size(11).text_color(t.dim).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { toggleFn(); cx.notify(); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
      .child(div().child(label)).child(div().text_color(t.muted).child(String(n)))
      .child(div().flex_1())
      .when(Boolean(right) && open, (el) => el.child(right));

    const icon = (a, size = 13) => (a?.icon ? (a.tint ? svg(a.icon).size(size).flex_none().text_color(t.foreground) : image(a.icon).w(size).h(size).flex_none())
      : svg("mods/over9k-todos/bot.svg").size(size).flex_none().text_color(t.muted));
    const option = (id, fn, kids) => h_flex().id(id).h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer()
      .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).children(kids);
    const starter = (x) => {
      const xs = [x].flat(), running = runningNow.slice(0, 4), known = this.agentChoices.slice(0, 6);
      const label = (text) => div().px(7).pt(4).pb(1).text_size(10.5).text_color(t.dim).child(text);
      return v_flex().relative().ml(30).mr(6).mb(6).p(3).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
        .child(div().id("starter-close").absolute().top(4).right(4).size(18).flex().items_center().justify_center().rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Close")
          .on_click((_e, cx) => { this.startFor = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.muted)))
        .when(running.length > 0, (el) => el.child(label(running.length > 1 ? "Current conversations" : "Current conversation"))
          .children(running.map((agent) => option(`send-${agent.address}`, () => this.sendTo(agent, xs), [
            icon(agent.program, 13),
            div().flex_1().min_w(0).truncate().child(agentName(agent)),
            div().size(6).flex_none().rounded(3).bg(t[agent.status] ?? t.idle),
          ]))))
        .when(known.length > 0, (el) => el.child(label("New conversation"))
          .children(known.map((agent) => option(`new-${agent.key}`, () => this.startAgent(agent, xs), [
            icon(agent, 13), div().flex_1().text_size(11.5).child(`Start ${agent.name}`),
          ]))))
        .when(!running.length && !known.length, (el) => el.child(div().px(7).py(5).text_size(11).text_color(t.dim).child("No local agent is available in this project. Install one in Herdr or open a running agent here.")));
    };

    const pickBar = () => {
      const open = picks.filter((x) => !x.done), identities = new Set(open.map((x) => x.identity));
      const allDone = picks.every((x) => x.done);
      const act = (id, icon, label, fn, color) => h_flex().id(id).h(24).px(6).gap(5).items_center().rounded(5).cursor_pointer().text_size(12)
        .flex_none()
        .text_color(color ?? t.muted).hover((s) => s.bg(t.hover).text_color(color ?? t.foreground))
        .on_click((_e, cx) => { fn(cx); cx.notify(); })
        .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none())).child(label);
      const canAgent = identities.size === 1 && open[0]?.identity === hereIdentity && (runningNow.length > 0 || this.agentChoices.length > 0);
      return v_flex().px(8).pb(4).gap(4)
        .child(v_flex().px(6).py(4).gap(2).rounded(8).bg(t.accent + "26")
          .child(h_flex().h(24).items_center()
            .child(div().flex_1().min_w(0).px(4).text_size(12).text_color(t.foreground).child(`${picks.length} selected`))
            .child(act("pick-clear", null, "Cancel", () => this.unpick(), t.dim)))
          .child(h_flex().flex_wrap().justify_between().gap(2).items_center()
          .child(act("pick-tick", "mods/workspace-chrome/check.svg", allDone ? "Mark not done" : "Mark done", (cx) => this.tickPicked(cx)))
          .when(canAgent, (el) => el.child(act("pick-send", "mods/over9k-todos/bot.svg", "Send to agent", () => { this.startFor = this.startFor === "sel" ? null : "sel"; })))
          .child(act("pick-del", "mods/workspace-chrome/x.svg", this.delArmed ? `Delete ${picks.length}? Click again` : "Delete", (cx) => {
            if (this.delArmed) { this.delArmed = false; return this.deletePicked(cx); }
            this.delArmed = true; cx.spawn(async (cx) => { await cx.sleep(3000); this.delArmed = false; cx.notify(); });
          }, this.delArmed ? t.ansi1 : null))))
        .when(this.startFor === "sel" && canAgent, (el) => el.child(starter(open).ml(0).mr(0).mb(0)));
    };
    const withStarter = (x) => [row(x), ...(this.startFor === x.key ? [starter(x)] : [])];

    const more = (id, label, fn) => div().id(id).px(5).py(2).rounded(4).cursor_pointer().text_size(11).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { fn(); cx.notify(); }).child(label);
    const notice = this.error || this.hereError || (this.malformed.length ? `${this.malformed.length} list file${this.malformed.length === 1 ? "" : "s"} could not be read.` : null);
    const details = this.malformed.map((entry) => `${entry.file}: ${entry.error}`).join("\n");
    return v_flex().size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("To-do"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${open.length} open`))
        .child(div().flex_1()))
      .child(h_flex().flex_wrap().min_h(30).gap(2).px(8).pt(5).items_center().text_size(11.5)
        .when(hereOk, (el) => el.child(chip("here", this.name(this.hereFolder), hereOpen || null, this.color(this.here, t), Boolean(this.filter), () => this.setMode("here"))))
        .child(chip("all", "All", open.length, null, !this.filter, () => this.setMode("all"))))
      .when(Boolean(notice), (el) => el.child(div().id("todo-notice").mx(8).mb(4).px(8).py(5).rounded(6).bg(t.raised).text_size(11).text_color(t.muted).truncate().tooltip(details || notice).child(notice)))
      .child(v_flex().px(8).pt(4).pb(4)
        .on_key_down((e, cx) => {
          if (!this.sugs.length) return;
          if (e.key === "down") this.sugAt = (this.sugAt + 1) % this.sugs.length;
          else if (e.key === "up") this.sugAt = (this.sugAt + this.sugs.length - 1) % this.sugs.length;
          else if (e.key === "tab") return this.accept(cx);
          else if (e.key === "escape") this.sugOff = this.typed;
          else return;
          cx.notify();
        })
        .child(Input.new(this.input).h(30).px(9).rounded(8).bg(t.raised).text_size(13).text_color(t.foreground))
        .when(this.sugs.length > 0, (el) => el.child(v_flex().mt(3).p(3).rounded(7).border_1().border_color(t.border).bg(t.popover)
          .children(this.sugs.map((g, i) => h_flex().id(`sug-${i}`).h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer().text_size(12.5)
            .when(i === this.sugAt, (el) => el.bg(t.selected)).hover((x) => x.bg(t.hover))
            .on_click((_e, cx) => { this.sugAt = i; this.accept(cx); this.input.focus(); })
            .when(Boolean(g.color), (el) => el.child(div().size(6).flex_none().rounded(3).bg(g.color)))
            .child(div().flex_1().truncate().text_color(t.foreground).child(g.label))
            .when(Boolean(g.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(g.hint))))))))
      .when(picks.length > 0, (el) => el.child(pickBar()))
      .child(v_flex().id("todo-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(8)
        .children(list.flatMap(withStarter))
        .when(!list.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim)
          .child(this.filter ? "Nothing left here" : `Nothing to do. New ones go to ${this.hereFolder ? this.name(this.hereFolder) : "this project"}.`)))
        .when(done.length > 0, (el) => el
          .child(section("done", "Done", done.length, !this.doneFolded, () => { this.doneFolded = !this.doneFolded; },
            div().id("done-clear").px(5).rounded(4).cursor_pointer().text_color(this.clearArmed ? t.ansi1 : t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                if (!this.clearArmed) { this.clearArmed = true; cx.spawn(async (cx) => { await cx.sleep(3000); this.clearArmed = false; cx.notify(); }); }
                else { this.clearArmed = false; this.clearDone(done, cx); }
                cx.notify();
              })
              .child(this.clearArmed ? `Clear ${done.length}?` : "Clear")))
          .children(this.doneFolded ? [] : done.slice(0, this.doneShown ?? 5).map(row))
          .when(!this.doneFolded && done.length > 5, (el) => el.child(h_flex().mx(4).mt(2).gap(2)
            .when(done.length > (this.doneShown ?? 5), (el) => el.child(more("done-more", `Show ${Math.min(10, done.length - (this.doneShown ?? 5))} more`, () => { this.doneShown = (this.doneShown ?? 5) + 10; })))
            .when((this.doneShown ?? 5) > 5, (el) => el.child(more("done-less", "Show less", () => { this.doneShown = 5; })))))));
  }
}
