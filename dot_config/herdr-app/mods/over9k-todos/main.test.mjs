import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { view } from "../../../../docs/tests/mod-view.mjs";
import { runningIn as realRunningIn } from "./agent-target.js";
import { dueEditArgs, takeDue } from "./date.js";

const folder = new URL(".", import.meta.url).pathname;
const moduleURL = new URL("./main.js", import.meta.url);
const cli = new URL("./todo.mjs", import.meta.url).pathname;

function host(overrides = {}) {
  const notifications = [];
  const mod = view(moduleURL, {
    notify: (message) => notifications.push(message),
    agentName: () => "Agent",
    taskPrompt: () => "work",
    takeDue,
    dueEditArgs,
    shared: () => null,
    home: () => "/home/test",
    spaces: () => [],
    panes: () => [],
    agents: () => [],
    runningIn: async () => [],
    sendToAgent: async () => ({ warning: null }),
    launchAgent: () => {},
    hc: async () => ({ code: 0 }),
    run: () => null,
    ...overrides,
  });
  return { mod, notifications };
}

function jobs() {
  const pending = [];
  const cx = { spawn(fn) { pending.push(fn(cx)); }, notify() {} };
  return { cx, settle: () => Promise.all(pending.splice(0)) };
}

test("a failed send shows an error and never a success notification", async () => {
  const { mod, notifications } = host({ sendToAgent: async () => { throw new Error("agent gone"); } });
  await mod.sendTo({ address: "t1" }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Could not send/);
  assert.doesNotMatch(notifications[0].title, /Sent to/);
});

test("a successful send reports success only after the helper returns", async () => {
  const { mod, notifications } = host();
  await mod.sendTo({ address: "t1" }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Sent to/);
});

test("a failed launch shows an error and never a success notification", async () => {
  const { mod, notifications } = host({ launchAgent: () => { throw new Error("space.new failed"); } });
  mod.hereFolder = "/work/repo";
  await mod.startAgent({ name: "Agent", run: ["agent"] }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Could not start/);
  assert.doesNotMatch(notifications[0].title, /Started/);
});

test("a local or remote space sets the current project without guessing", async () => {
  let spacesNow = [{ active: true, machine: null, folder: "/work/space" }];
  const { mod } = host({
    spaces: () => spacesNow,
    focused: () => ({ cwd: "/work/repo/src" }),
    agents: () => [],
    home: () => "/home/test",
    shared: () => null,
  });
  mod.refresh = async () => {};
  const local = jobs();
  mod.findHere(local.cx);
  await local.settle();
  assert.equal(mod.hereFolder, "/work/repo/src");
  assert.equal(mod.hereError, null);
  spacesNow = [{ active: true, machine: "laptop", folder: "/work/repo/src" }];
  mod.hereFrom = null;
  mod.findHere({ notify() {} });
  assert.equal(mod.hereFolder, null);
  assert.match(mod.hereError, /local-only/);
});

test("saved projects without a folder remain available through #project", async () => {
  const { mod } = host();
  mod.lists = {
    current: { identity: "current", slug: "current", folder: "/work/current", rawHash: "current-hash", items: [] },
    saved: { identity: "saved", slug: "saved", rawHash: "saved-hash", items: [] },
  };
  mod.here = mod.lists.current;
  mod.hereFolder = "/work/current";
  const choices = mod.projectChoices({});
  assert.ok(choices.some((choice) => choice.identity === "saved" && choice.folder === null));
  assert.equal(mod.projectFor("saved").identity, "saved");

  const calls = [];
  mod.input = { set_value(value) { calls.push(value); } };
  mod.typed = "new task #saved";
  mod.mutate = async (command, args, target) => { calls.push({ command, args, target }); return {}; };
  mod.refresh = async () => {};
  const { cx, settle } = jobs();
  mod.add(mod.typed, cx);
  await settle();
  assert.equal(calls[0].target.identity, "saved");
  assert.equal(calls[0].target.rawHash, "saved-hash");
  assert.equal(calls[1], "");
});

test("same project names stay ambiguous unless their Git identities match", async () => {
  const folder = "/work/new/api";
  const { mod, notifications } = host({ spaces: () => [{ machine: null, folder, tabs: [] }] });
  mod.lists = { old: { identity: "old", slug: "api", rawHash: "old-hash", items: [] } };
  mod.hereFolder = folder;
  mod.folderIdentities = new Map();
  mod.folderIdentities.set(folder, { identity: "new", git: true });
  assert.equal(mod.projectFor("api"), null);
  mod.input = { set_value() {} };
  const run = jobs();
  mod.add("task #api", run.cx);
  await run.settle();
  assert.match(notifications[0].title, /not unique/i);

  mod.folderIdentities.set(folder, { identity: "old", git: true });
  const choices = mod.projectChoices({});
  assert.equal(choices.filter((choice) => choice.key === "api").length, 1);
  assert.equal(mod.projectFor("api").identity, "old");
});

test("a failed add keeps the draft; success clears it", async () => {
  const { mod } = host();
  mod.lists = { current: { identity: "current", slug: "current", folder: "/work/current", rawHash: "hash", items: [] } };
  mod.here = mod.lists.current;
  mod.hereFolder = "/work/current";
  mod.typed = "keep me";
  const values = [];
  mod.input = { set_value(value) { values.push(value); } };
  mod.mutate = async () => null;
  mod.refresh = async () => {};
  let run = jobs();
  mod.add(mod.typed, run.cx);
  await run.settle();
  assert.deepEqual(values, []);
  assert.equal(mod.typed, "keep me");

  mod.mutate = async () => ({});
  run = jobs();
  mod.add(mod.typed, run.cx);
  await run.settle();
  assert.deepEqual(values, [""]);
  assert.equal(mod.typed, "");
});

test("a failed edit keeps the editor open; success closes it", async () => {
  const { mod } = host();
  mod.lists = { current: { identity: "current", slug: "current", folder: "/work/current", rawHash: "hash", items: [] } };
  mod.editing = { identity: "current", id: "task-id", text: "old", due: null };
  mod.editInput = { value: () => "new" };
  mod.mutate = async () => null;
  mod.refresh = async () => {};
  let run = jobs();
  mod.saveEdit(run.cx);
  await run.settle();
  assert.ok(mod.editing);
  assert.equal(mod.savingEdit, false);

  mod.mutate = async () => ({});
  run = jobs();
  mod.saveEdit(run.cx);
  await run.settle();
  assert.equal(mod.editing, null);
});

test("an empty edit is an error and never deletes the task", async () => {
  const { mod, notifications } = host();
  mod.lists = { current: { identity: "current", slug: "current", folder: "/work/current", rawHash: "hash", items: [] } };
  mod.editing = { identity: "current", id: "task-id", text: "old", due: null };
  mod.editInput = { value: () => "" };
  let calls = 0;
  mod.mutate = async () => { calls++; return {}; };
  const run = jobs();
  mod.saveEdit(run.cx);
  await run.settle();
  assert.equal(calls, 0);
  assert.ok(mod.editing);
  assert.match(notifications[0].title, /needs text/i);
});

test("a Markdown refresh replaces the panel's snapshot", async () => {
  const all = { dataDir: "/data", malformed: [], projects: [{ identity: "id", slug: "repo", file: "repo.md", rawHash: "h", items: [{ id: "task-id", text: "before", done: false, due: null, doneOn: null }] }] };
  const current = { ...all.projects[0], folder: "/work/repo", identity: "id" };
  const { mod } = host({
    exec: async (command, args) => {
      if (args[0] === "list" && args.includes("--all")) return { code: 0, stdout: JSON.stringify(all), stderr: "" };
      if (args[0] === "list") return { code: 0, stdout: JSON.stringify(current), stderr: "" };
      if (args[0] === "identity") return { code: 0, stdout: JSON.stringify({ identity: "id", git: true }), stderr: "" };
      return { code: 0, stdout: process.cwd(), stderr: "" };
    },
    agents: () => [],
    panes: () => [],
    spaces: () => [],
  });
  mod.cliOk = true;
  mod.cli = "todo.mjs";
  mod.hereFolder = "/work/repo";
  mod.folderIdentities = new Map();
  mod.lists = { id: { identity: "id", slug: "repo", items: [{ id: "task-id", text: "old", done: false, due: null, doneOn: null }] } };
  await mod.refresh({ notify() {} });
  assert.equal(mod.lists.id.items[0].text, "before");
});

test("agent refresh is single-flight and shares identity work", async () => {
  let identities = 0, realpaths = 0;
  const agents = [{ address: "t1" }, { address: "t2" }];
  const panes = [{ terminal: "t1", tab: "tab", cwd: "/work/repo" }, { terminal: "t2", tab: "tab", cwd: "/work/repo" }];
  const local = [{ machine: null, tabs: [{ id: "tab" }] }];
  const { mod } = host({
    exec: async (command, args) => {
      if (command === "realpath") { realpaths++; return { code: 0, stdout: args[1], stderr: "" }; }
      if (args[0] === "identity") {
        identities++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { code: 0, stdout: JSON.stringify({ identity: "git-common", git: true }), stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
    agents: () => agents,
    panes: () => panes,
    spaces: () => local,
    runningIn: realRunningIn,
  });
  mod.cliOk = true;
  mod.cli = "todo.mjs";
  mod.hereFolder = "/work/repo";
  mod.agentsRefreshing = null;
  const cx = { notify() {} };
  await Promise.all([mod.refreshAgents(cx), mod.refreshAgents(cx)]);
  assert.equal(realpaths, 1);
  assert.equal(identities, 1);
  assert.equal(mod.runningAgents.length, 2);
});

test("folder identities are reused until TTL or the folder set changes", async () => {
  let identities = 0, folders = ["/work/one"], identity = "one";
  const { mod } = host({
    spaces: () => folders.map((folder) => ({ machine: null, folder, tabs: [] })),
    exec: async (_command, args) => {
      identities++;
      return { code: 0, stdout: JSON.stringify({ identity: identity || args[args.length - 1], git: true }), stderr: "" };
    },
  });
  mod.cli = "todo.mjs";
  mod.folderIdentities = new Map();
  mod.identityTtlMs = 60_000;
  const cx = { notify() {} };
  await mod.refreshFolderIdentities(cx);
  await mod.refreshFolderIdentities(cx);
  assert.equal(identities, 1);
  folders = ["/work/two"];
  await mod.refreshFolderIdentities(cx);
  assert.equal(identities, 2);
  assert.ok(!mod.folderIdentities.has("/work/one"));

  identity = "two-replaced";
  mod.identityTtlMs = 0;
  await mod.refreshFolderIdentities(cx);
  assert.equal(mod.folderIdentities.get("/work/two").identity, "two-replaced");
});

test("an identity error removes the old value instead of confirming it", async () => {
  let fail = false;
  const { mod } = host({
    spaces: () => [{ machine: null, folder: "/work/app", tabs: [] }],
    exec: async () => fail ? { code: 1, stdout: "", stderr: "not a repository" } : { code: 0, stdout: JSON.stringify({ identity: "old", git: true }), stderr: "" },
  });
  mod.cli = "todo.mjs";
  mod.folderIdentities = new Map();
  mod.identityTtlMs = 0;
  const cx = { notify() {} };
  await mod.refreshFolderIdentities(cx);
  assert.equal(mod.folderIdentities.get("/work/app").identity, "old");
  fail = true;
  await mod.refreshFolderIdentities(cx);
  assert.ok(!mod.folderIdentities.has("/work/app"));
});

test("identity TTL picks up a different repository at the same path", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "over9k-identity-ttl-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = path.join(root, "app"), data = path.join(root, "data");
  const repository = async () => {
    await fs.mkdir(app, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: app, stdio: "pipe" });
  };
  await repository();
  const { mod } = host({
    spaces: () => [{ machine: null, folder: app, tabs: [] }],
    exec: async (command, args) => {
      if (command === "realpath") return { code: 0, stdout: execFileSync("realpath", ["-e", args[1]], { encoding: "utf8" }).trim(), stderr: "" };
      if (args[0] === "identity") return { code: 0, stdout: execFileSync(cli, args, { env: { ...process.env, XDG_DATA_HOME: data }, encoding: "utf8" }), stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  });
  mod.cli = cli;
  mod.cliOk = true;
  mod.identityTtlMs = 0;
  mod.folderIdentities = new Map();
  mod.lists = {};
  const cx = { notify() {} };
  await mod.refreshFolderIdentities(cx);
  const first = mod.folderIdentities.get(app).identity;

  await fs.rm(app, { recursive: true, force: true });
  const source = path.join(root, "source");
  await fs.mkdir(source, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: source, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: source, stdio: "pipe" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: source, stdio: "pipe" });
  await fs.writeFile(path.join(source, "README"), "replacement\n");
  execFileSync("git", ["add", "README"], { cwd: source, stdio: "pipe" });
  execFileSync("git", ["commit", "-qm", "replacement"], { cwd: source, stdio: "pipe" });
  execFileSync("git", ["worktree", "add", "-q", "-b", "replacement", app], { cwd: source, stdio: "pipe" });
  await mod.refreshFolderIdentities(cx);
  const second = mod.folderIdentities.get(app).identity;
  assert.notEqual(second, first);
  assert.equal(mod.projectTargets({}).find((target) => target.folder === app).identity, second);
});

test("bulk tick uses one CLI mutation per project and keeps projects independent", async () => {
  const { mod } = host();
  mod.lists = {
    p1: { identity: "p1", slug: "one", rawHash: "h1", items: [{ id: "a", text: "a", done: false }, { id: "b", text: "b", done: false }] },
    p2: { identity: "p2", slug: "two", rawHash: "h2", items: [{ id: "c", text: "c", done: false }, { id: "d", text: "d", done: false }] },
  };
  mod.sel = new Map([
    [JSON.stringify(["p1", "a"]), "a"], [JSON.stringify(["p1", "b"]), "b"],
    [JSON.stringify(["p2", "c"]), "c"], [JSON.stringify(["p2", "d"]), "d"],
  ]);
  const calls = [];
  mod.mutate = async (command, ids, target) => { calls.push({ command, ids, identity: target.identity }); return target.identity === "p1" ? null : {}; };
  mod.refresh = async () => {};
  const run = jobs();
  mod.tickPicked(run.cx);
  await run.settle();
  assert.deepEqual(calls.map((call) => call.identity), ["p1", "p2"]);
  assert.deepEqual(calls.map((call) => call.command), ["done-many", "done-many"]);
  assert.deepEqual(calls.map((call) => call.ids.length), [2, 2]);
});

test("bulk delete uses one CLI mutation per project", async () => {
  const { mod } = host();
  mod.lists = {
    p1: { identity: "p1", slug: "one", rawHash: "h1", items: [{ id: "a", text: "a" }, { id: "b", text: "b" }] },
    p2: { identity: "p2", slug: "two", rawHash: "h2", items: [{ id: "c", text: "c" }] },
  };
  mod.sel = new Map([[JSON.stringify(["p1", "a"]), "a"], [JSON.stringify(["p1", "b"]), "b"], [JSON.stringify(["p2", "c"]), "c"]]);
  const calls = [];
  mod.mutate = async (command, ids, target) => { calls.push({ command, ids, identity: target.identity }); return {}; };
  mod.refresh = async () => {};
  const run = jobs();
  mod.deletePicked(run.cx);
  await run.settle();
  assert.deepEqual(calls.map((call) => call.command), ["rm-many", "rm-many"]);
  assert.deepEqual(calls.map((call) => call.ids.length), [2, 1]);
});

test("the app loads the panel", { skip: hasApp() ? false : "herdr-app is not installed" }, () => {
  const out = execFileSync("herdr-app", ["check", folder], { encoding: "utf8", stdio: "pipe" });
  assert.match(out, /check passed/);
});

function hasApp() {
  try {
    execFileSync("herdr-app", ["--version"], { stdio: "pipe" });
    return true;
  } catch { return false; }
}
