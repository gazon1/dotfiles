import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { add, listAll, parseList, readList, resolveIdentity, resolveProject, serializeList, TodoError } from "./store.mjs";

const git = promisify(execFile);
const cli = fileURLToPath(new URL("./todo.mjs", import.meta.url));

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "over9k-todos-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function repo(root, name = "repo") {
  const folder = path.join(root, name);
  await fs.mkdir(folder, { recursive: true });
  await git("git", ["init", "-q"], { cwd: folder });
  await git("git", ["config", "user.email", "test@example.com"], { cwd: folder });
  await git("git", ["config", "user.name", "Test"], { cwd: folder });
  await fs.writeFile(path.join(folder, "README"), "test\n");
  await git("git", ["add", "README"], { cwd: folder });
  await git("git", ["commit", "-qm", "init"], { cwd: folder });
  return folder;
}

function runCli(args, { cwd, xdg, extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, XDG_DATA_HOME: xdg, ...extraEnv };
    const child = spawn(cli, args, { cwd, env });
    let stdout = "", stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function runCliWithFd(args, fd, { xdg } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, XDG_DATA_HOME: xdg }, stdio: ["ignore", "pipe", "pipe", fd] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function listed(folder, xdg) {
  const result = await runCli(["list", "--json", "--project", folder], { xdg });
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function holdLock(project) {
  return new Promise((resolve, reject) => {
    const child = spawn("flock", [`${project.path}.lock`, "sh", "-c", "printf ready; sleep 30"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    child.once("error", reject);
    child.stdout.once("data", (data) => {
      if (String(data) === "ready") resolve(child);
      else reject(new Error(`unexpected lock output: ${data}`));
    });
  });
}

test("the installed CLI is executable by its absolute path", async (t) => {
  const root = await temp(t);
  const result = await runCli(["--version"], { xdg: path.join(root, "data") });
  assert.equal(result.code, 0);
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("worktrees share one canonical list outside the project", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data");
  const main = await repo(root, "project");
  const worktree = path.join(root, "worktree");
  await git("git", ["worktree", "add", "-q", "-b", "other", worktree], { cwd: main });

  const a = await resolveProject(main, path.join(xdg, "over9k", "todos"));
  const b = await resolveProject(worktree, path.join(xdg, "over9k", "todos"));
  assert.equal(a.identity, b.identity);
  assert.equal(a.path, b.path);
  assert.equal(a.slug, "project");
  assert.ok(a.path.startsWith(xdg));
  assert.ok(!a.path.startsWith(main));

  assert.equal((await runCli(["add", "from the main checkout", "--project", main], { xdg })).code, 0);
  assert.equal((await listed(worktree, xdg)).items[0].text, "from the main checkout");
});

test("replacing a checkout at the same path creates a new identity and cannot reuse the old list", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const app = await repo(root, "app");
  const first = await resolveProject(app, dir);
  assert.equal((await runCli(["add", "old task", "--project", app], { xdg })).code, 0);
  const oldRaw = await fs.readFile(first.path, "utf8");

  await fs.rm(app, { recursive: true, force: true });
  const replacement = await repo(root, "app");
  const second = await resolveProject(replacement, dir);
  assert.notEqual(second.identity, first.identity);
  assert.notEqual(second.path, first.path);
  assert.equal((await readList(second)).rawHash, null);
  assert.match(oldRaw, /old task/);
  assert.equal(await fs.readFile(first.path, "utf8"), oldRaw);
  await assert.rejects(() => resolveIdentity(first.identity, dir), /stale/i);
  const all = await listAll(dir);
  assert.ok(!all.projects.some((project) => project.identity === first.identity));
  assert.ok(all.malformed.some((entry) => entry.file === first.file && /stale/i.test(entry.error)));

  assert.equal((await runCli(["add", "new task", "--project", app], { xdg })).code, 0);
  assert.deepEqual((await readList(second)).items.map((item) => item.text), ["new task"]);
  assert.match(await fs.readFile(first.path, "utf8"), /old task/);
});

test("a checkout replaced while a writer waits for the lock is rejected", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos"), app = await repo(root, "app");
  const project = await resolveProject(app, dir);
  assert.equal((await runCli(["add", "old task", "--project", app], { xdg })).code, 0);
  const oldRaw = await fs.readFile(project.path, "utf8");
  await fs.mkdir(project.dataDir, { recursive: true });
  const holder = await holdLock(project);
  t.after(() => { try { process.kill(-holder.pid, "SIGKILL"); } catch {} });
  const writer = runCli(["add", "must not land", "--identity", project.identity], { xdg, extraEnv: { OVER9K_TODOS_LOCK_WAIT_SECONDS: "5" } });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await fs.rm(app, { recursive: true, force: true });
  await repo(root, "app");
  const closed = new Promise((resolve) => holder.once("close", resolve));
  process.kill(-holder.pid, "SIGKILL");
  await closed;
  const result = await writer;
  assert.equal(result.code, 4);
  assert.match(result.stderr, /stale/i);
  assert.equal(await fs.readFile(project.path, "utf8"), oldRaw);
});

test("a non-Git folder still has one canonical identity", async (t) => {
  const root = await temp(t), folder = path.join(root, "plain");
  await fs.mkdir(folder);
  const a = await resolveProject(folder, path.join(root, "data"));
  const b = await resolveProject(folder, path.join(root, "data"));
  assert.match(a.identity, /^dir:/);
  assert.equal(a.identityPath, folder);
  assert.equal(a.path, b.path);
});

test("a non-Git identity becomes stale when the same directory is initialized as Git", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos"), folder = path.join(root, "plain");
  await fs.mkdir(folder);
  const before = await resolveProject(folder, dir);
  assert.equal((await runCli(["add", "old plain task", "--project", folder], { xdg })).code, 0);
  const oldRaw = await fs.readFile(before.path, "utf8");
  await git("git", ["init", "-q"], { cwd: folder });
  const after = await resolveProject(folder, dir);
  assert.notEqual(after.identity, before.identity);
  await assert.rejects(() => resolveIdentity(before.identity, dir), /stale|became a Git/i);
  const all = await listAll(dir);
  assert.ok(!all.projects.some((project) => project.identity === before.identity));
  assert.equal(await fs.readFile(before.path, "utf8"), oldRaw);
  const mutation = await runCli(["add", "must not land", "--identity", before.identity], { xdg });
  assert.equal(mutation.code, 4);
  assert.equal(await fs.readFile(before.path, "utf8"), oldRaw);
});

test("repositories with colliding folder names get different identities and files", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const one = await repo(path.join(root, "one"), "same-name");
  const two = await repo(path.join(root, "two"), "same-name");
  const a = await resolveProject(one, dir), b = await resolveProject(two, dir);
  assert.notEqual(a.identity, b.identity);
  assert.notEqual(a.path, b.path);
  assert.equal(a.slug, b.slug);
  assert.equal((await runCli(["add", "one", "--project", one], { xdg })).code, 0);
  assert.equal((await runCli(["add", "two", "--project", two], { xdg })).code, 0);
  assert.deepEqual((await readList(a)).items.map((item) => item.text), ["one"]);
  assert.deepEqual((await readList(b)).items.map((item) => item.text), ["two"]);
});

test("a stored identity that does not match the project is refused", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root);
  const project = await resolveProject(folder, dir);
  const other = await repo(path.join(root, "other"), "other");
  const otherProject = await resolveProject(other, dir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(project.path, serializeList(otherProject.identity, [{ id: "12345678", done: false, text: "wrong", due: null, doneOn: null }]));
  const before = await fs.readFile(project.path, "utf8");
  await assert.rejects(() => readList(project), /another project/i);
  const result = await runCli(["add", "must not be written", "--project", folder], { xdg });
  assert.equal(result.code, 4);
  assert.equal(await fs.readFile(project.path, "utf8"), before);
});

test("direct store mutations are refused unless the CLI owns the flock", async (t) => {
  const root = await temp(t), folder = await repo(root), project = await resolveProject(folder, path.join(root, "data"));
  await assert.rejects(() => add(project, "not locked"), /flock/i);
  assert.equal((await readList(project)).rawHash, null);
});

test("a fake lock environment does not bypass flock", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const env = { OVER9K_TODOS_LOCK_HELD: "1" };
  const writes = await Promise.all([
    runCli(["add", "first", "--project", folder], { xdg, extraEnv: env }),
    runCli(["add", "second", "--project", folder], { xdg, extraEnv: env }),
  ]);
  assert.deepEqual(writes.map((result) => result.code), [0, 0]);
  assert.deepEqual(new Set((await listed(folder, xdg)).items.map((item) => item.text)), new Set(["first", "second"]));

  const internal = await runCli(["--locked", "add", "must not land", "--project", folder], { xdg, extraEnv: env });
  assert.equal(internal.code, 75);
  assert.match(internal.stderr, /process that holds the flock/i);
  assert.equal((await listed(folder, xdg)).items.length, 2);
});

test("an ordinary open descriptor is not proof of a flock", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  await fs.mkdir(project.dataDir, { recursive: true });
  const fd = await fs.open(`${project.path}.lock`, "a+");
  t.after(() => fd.close());
  const result = await runCliWithFd(["--locked", "add", "must not land", "--project", folder], fd.fd, { xdg });
  assert.equal(result.code, 75);
  assert.match(result.stderr, /process that holds the flock/i);
  assert.equal((await readList(project)).rawHash, null);
});

test("a descriptor for another lock file is not a lock of this one", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  await fs.mkdir(project.dataDir, { recursive: true });
  await fs.writeFile(`${project.path}.lock`, "");
  const other = path.join(root, "another.lock");
  const fd = await fs.open(other, "a+");
  t.after(() => fd.close());
  const result = await runCliWithFd(["--locked", "add", "must not land", "--project", folder], fd.fd, { xdg });
  assert.equal(result.code, 75);
  assert.match(result.stderr, /process that holds the flock/i);
  assert.equal((await readList(project)).rawHash, null);
});

test("malformed lists are rejected and left untouched", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data");
  const folder = await repo(root), dir = path.join(xdg, "over9k", "todos");
  const project = await resolveProject(folder, dir);
  await fs.mkdir(dir, { recursive: true });
  const broken = "not a list\n- [ ] half a task\n";
  await fs.writeFile(project.path, broken);
  const result = await runCli(["add", "new task", "--project", folder, "--json"], { xdg });
  assert.equal(result.code, 4);
  assert.match(result.stderr, /identity header/i);
  assert.equal(await fs.readFile(project.path, "utf8"), broken);
  const all = await listAll(dir);
  assert.equal(all.projects.length, 0);
  assert.equal(all.malformed.length, 1);
});

test("concurrent adds are serialized and every read is a complete Markdown list", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  let finished = false;
  const readErrors = [];
  const reader = (async () => {
    while (!finished) {
      try { await readList(project); } catch (error) { readErrors.push(error); }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  })();
  // The writers wait for the lock for as long as the test needs: the deadline
  // of five seconds is the one of a busy machine, and a writer that is refused
  // for it is not a lost update - that is covered by the test of the deadline.
  const writers = Array.from({ length: 20 }, (_, i) => runCli(["add", `task ${i}`, "--project", folder], { xdg, extraEnv: { OVER9K_TODOS_LOCK_WAIT_SECONDS: "60" } }));
  const results = await Promise.all(writers);
  finished = true;
  await reader;
  assert.deepEqual(results.map((result) => result.code), Array(20).fill(0));
  assert.deepEqual(readErrors, []);
  const list = await readList(project);
  assert.equal(list.items.length, 20);
  assert.equal(new Set(list.items.map((item) => item.id)).size, 20);
  assert.deepEqual(new Set(list.items.map((item) => item.text)), new Set(Array.from({ length: 20 }, (_, i) => `task ${i}`)));
  assert.ok(!(await fs.readdir(dir)).some((name) => name.endsWith(".tmp")));
});

test("concurrent tick, edit and delete operations do not lose or truncate items", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  for (let i = 0; i < 10; i++) assert.equal((await runCli(["add", `task ${i}`, "--project", folder], { xdg })).code, 0);

  const wait = { OVER9K_TODOS_LOCK_WAIT_SECONDS: "60" };
  const ticks = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["done", `task ${i}`, "--project", folder], { xdg, extraEnv: wait })));
  assert.deepEqual(ticks.map((result) => result.code), Array(10).fill(0));
  assert.ok((await readList(project)).items.every((item) => item.done));

  const edits = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["edit", `task ${i}`, `edited ${i}`, "--project", folder], { xdg, extraEnv: wait })));
  assert.deepEqual(edits.map((result) => result.code), Array(10).fill(0));
  assert.deepEqual(new Set((await readList(project)).items.map((item) => item.text)), new Set(Array.from({ length: 10 }, (_, i) => `edited ${i}`)));

  const deletes = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["rm", `edited ${i}`, "--project", folder], { xdg, extraEnv: wait })));
  assert.deepEqual(deletes.map((result) => result.code), Array(10).fill(0));
  assert.deepEqual((await readList(project)).items, []);
});

test("duplicate descriptions use stable ids and repeated completion is idempotent", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root), project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  assert.equal((await runCli(["add", "same task", "--project", folder], { xdg })).code, 0);
  assert.equal((await runCli(["add", "same task", "--project", folder], { xdg })).code, 0);
  let items = (await listed(folder, xdg)).items;
  assert.notEqual(items[0].id, items[1].id);
  const first = items[0].id;
  const ambiguous = await runCli(["done", "same task", "--project", folder], { xdg });
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /more than one item; use its id/i);

  assert.equal((await runCli(["done", first, "--project", folder], { xdg })).code, 0);
  items = (await listed(folder, xdg)).items;
  assert.equal(items[0].done, true);
  assert.equal(items[1].done, false);
  const doneOn = items[0].doneOn;

  assert.equal((await runCli(["done", first, "--project", folder], { xdg })).code, 0);
  items = (await listed(folder, xdg)).items;
  assert.equal(items[0].doneOn, doneOn);
  assert.equal(items[0].id, first);

  assert.equal((await runCli(["edit", first, "first edited", "--project", folder], { xdg })).code, 0);
  items = (await listed(folder, xdg)).items;
  assert.equal(items[0].id, first);
  assert.equal(items[0].text, "first edited");
  assert.equal(items[1].text, "same task");

  const raw = await fs.readFile(project.path, "utf8");
  const [header, ...lines] = raw.trimEnd().split("\n");
  await fs.writeFile(project.path, `${header}\n${lines.reverse().join("\n")}\n`);
  assert.deepEqual(new Set((await readList(project)).items.map((item) => item.id)), new Set(items.map((item) => item.id)));

});

test("two clicks on one snapshot cannot both redirect a completion", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  assert.equal((await runCli(["add", "same task", "--project", folder], { xdg })).code, 0);
  assert.equal((await runCli(["add", "same task", "--project", folder], { xdg })).code, 0);
  const before = await listed(folder, xdg);
  const id = before.items[1].id;
  const args = ["done", id, "--expect", before.rawHash, "--project", folder];
  const results = await Promise.all([runCli(args, { xdg }), runCli(args, { xdg })]);
  assert.deepEqual(results.map((result) => result.code).sort(), [0, 3]);
  const after = await listed(folder, xdg);
  assert.equal(after.items[0].done, false);
  assert.equal(after.items[1].done, true);
});

test("bulk tick and delete are atomic and reject duplicate or missing ids", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  for (const text of ["a", "b", "c", "d"]) assert.equal((await runCli(["add", text, "--project", folder], { xdg })).code, 0);
  const snapshot = await listed(folder, xdg), ids = Object.fromEntries(snapshot.items.map((item) => [item.text, item.id]));
  assert.equal((await runCli(["add", "other", "--project", folder], { xdg })).code, 0);
  const conflict = await runCli(["done-many", ids.a, ids.b, "--expect", snapshot.rawHash, "--project", folder], { xdg });
  assert.equal(conflict.code, 3);
  let items = (await listed(folder, xdg)).items;
  assert.equal(items.find((item) => item.id === ids.a).done, false);
  assert.equal(items.find((item) => item.id === ids.b).done, false);

  const current = await listed(folder, xdg);
  assert.equal((await runCli(["done-many", ids.a, ids.b, "--expect", current.rawHash, "--project", folder], { xdg })).code, 0);
  items = (await listed(folder, xdg)).items;
  assert.equal(items.find((item) => item.id === ids.a).done, true);
  assert.equal(items.find((item) => item.id === ids.b).done, true);

  const after = await listed(folder, xdg);
  const duplicate = await runCli(["done-many", ids.c, ids.c, "--expect", after.rawHash, "--project", folder], { xdg });
  assert.equal(duplicate.code, 2);
  const missing = await runCli(["done-many", ids.c, "does-not-exist", "--expect", after.rawHash, "--project", folder], { xdg });
  assert.equal(missing.code, 2);
  assert.equal((await listed(folder, xdg)).items.find((item) => item.id === ids.c).done, false);

  assert.equal((await runCli(["rm-many", ids.c, ids.d, "--expect", after.rawHash, "--project", folder], { xdg })).code, 0);
  assert.deepEqual(new Set((await listed(folder, xdg)).items.map((item) => item.id)), new Set([ids.a, ids.b, items.find((item) => item.text === "other").id]));
});

test("legacy lists retain tasks and completion times when migrated by a mutation", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  await fs.mkdir(dir, { recursive: true });
  const identity = Buffer.from(project.identity, "utf8").toString("base64url");
  await fs.writeFile(project.path, `<!-- over9k-todos: v1 ${identity} -->\n- [x] old done <!-- done: 2026-12-01 10:00 -->\n- [ ] old open\n`);
  const before = await readList(project);
  assert.equal(before.items.length, 2);
  assert.match(before.items[0].id, /^legacy-/);
  assert.equal(before.items[0].doneOn, "2026-12-01 10:00");

  assert.equal((await runCli(["done", before.items[0].id, "--project", folder], { xdg })).code, 0);
  const migrated = await fs.readFile(project.path, "utf8");
  assert.match(migrated, /<!-- id: /);
  assert.match(migrated, /<!-- done: 2026-12-01 10:00 -->/);
  const after = await readList(project);
  assert.equal(after.items[0].id, before.items[0].id);
  assert.equal(after.items[0].doneOn, before.items[0].doneOn);
});

test("a due date is set by add and removed by edit", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  assert.equal((await runCli(["add", "dated", "--due", "2026-12-10 15:00", "--project", folder], { xdg })).code, 0);
  const id = (await listed(folder, xdg)).items[0].id;
  const result = await runCli(["edit", id, "dated", "--due", "", "--project", folder], { xdg });
  assert.equal(result.code, 0);
  assert.equal((await listed(folder, xdg)).items[0].due, null);
});

test("a held flock blocks writes, and killing its owner releases the lock", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  await fs.mkdir(project.dataDir, { recursive: true });
  const holder = await holdLock(project);
  t.after(() => { try { process.kill(-holder.pid, "SIGKILL"); } catch {} });
  const blocked = await runCli(["add", "must not land", "--project", folder], { xdg, extraEnv: { OVER9K_TODOS_LOCK_WAIT_SECONDS: "0.2" } });
  assert.equal(blocked.code, 75);
  assert.match(blocked.stderr, /flock|lock/i);
  const fd = await fs.open(`${project.path}.lock`, "a+");
  const bypass = await runCliWithFd(["--locked", "add", "bypass", "--project", folder], fd.fd, { xdg });
  await fd.close();
  assert.equal(bypass.code, 75);
  assert.match(bypass.stderr, /process that holds the flock/i);
  const closed = new Promise((resolve) => holder.once("close", resolve));
  process.kill(-holder.pid, "SIGKILL");
  await closed;
  const recovered = await runCli(["add", "after crash", "--project", folder], { xdg });
  assert.equal(recovered.code, 0, recovered.stderr);
  assert.equal((await readList(project)).items[0].text, "after crash");
});

test("a missing flock fails clearly and writes nothing", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root), bin = path.join(root, "bin");
  await fs.mkdir(bin);
  await fs.symlink(process.execPath, path.join(bin, "node"));
  const gitPath = (await git("sh", ["-c", "command -v git"])).stdout.trim();
  await fs.symlink(gitPath, path.join(bin, "git"));
  const result = await runCli(["add", "must not land", "--project", folder], { xdg, extraEnv: { PATH: bin } });
  assert.equal(result.code, 75);
  assert.match(result.stderr, /flock is required/i);
  assert.equal((await readList(await resolveProject(folder, path.join(xdg, "over9k", "todos")))).rawHash, null);
});

test("a failed atomic replacement leaves the previous list intact", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  assert.equal((await runCli(["add", "before", "--project", folder], { xdg })).code, 0);
  const before = await fs.readFile(project.path, "utf8");
  await fs.chmod(project.dataDir, 0o500);
  const result = await runCli(["add", "cannot write", "--project", folder], { xdg });
  await fs.chmod(project.dataDir, 0o700);
  assert.equal(result.code, 74);
  assert.equal(await fs.readFile(project.path, "utf8"), before);
  assert.ok(!(await fs.readdir(project.dataDir)).some((name) => name.endsWith(".tmp")));
});

test("an XDG data directory reached through a symlink still locks and writes", async (t) => {
  const root = await temp(t), real = path.join(root, "real"), link = path.join(root, "link"), folder = await repo(root, "repo");
  await fs.mkdir(real, { recursive: true });
  await fs.symlink(real, link);
  const result = await runCli(["add", "through symlink", "--project", folder], { xdg: link });
  assert.equal(result.code, 0, result.stderr);
  const project = await resolveProject(folder, path.join(link, "over9k", "todos"));
  assert.equal((await readList(project)).items[0].text, "through symlink");
  assert.ok(await fs.stat(path.join(real, "over9k", "todos", project.file)));
});

test("an XDG data directory under a symlinked parent still locks and writes", async (t) => {
  const root = await temp(t), real = path.join(root, "real"), link = path.join(root, "link"), folder = await repo(root, "repo");
  await fs.mkdir(real, { recursive: true });
  await fs.symlink(real, link);
  const xdg = path.join(link, "data");
  const result = await runCli(["add", "through a symlinked parent", "--project", folder], { xdg });
  assert.equal(result.code, 0, result.stderr);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  assert.equal((await readList(project)).items[0].text, "through a symlinked parent");
  assert.ok(await fs.stat(path.join(real, "data", "over9k", "todos", project.file)));
});

test("a flock on another file does not open this one", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root);
  const project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  await fs.mkdir(project.dataDir, { recursive: true });
  // The lock of this list exists, so the check finds the file and has to judge
  // the lock itself: a flock on another file is not a flock on this one.
  await fs.writeFile(`${project.path}.lock`, "");
  const other = path.join(root, "other.lock");
  const result = await new Promise((resolve) => {
    const child = spawn("flock", ["-F", other, process.execPath, cli, "--locked", "add", "must not land", "--project", folder], {
      env: { ...process.env, XDG_DATA_HOME: xdg },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 75);
  assert.match(result.stderr, /process that holds the flock/i);
  assert.equal((await readList(project)).rawHash, null);
});

test("listAll rejects a file whose name does not match its stored identity", async (t) => {
  const root = await temp(t), dir = path.join(root, "data", "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "wrong.md"), serializeList(project.identity, []));
  const all = await listAll(dir);
  assert.equal(all.projects.length, 0);
  assert.match(all.malformed[0].error, /filename does not match/i);
});

test("malformed ids and lines are reported without discarding the file", () => {
  const identity = `git:${Buffer.from("/tmp/project/.git", "utf8").toString("base64url")}:1:1:1`;
  const header = `<!-- over9k-todos: v1 ${Buffer.from(identity, "utf8").toString("base64url")} -->`;
  assert.throws(() => parseList(`${header}\n- [ ] ok <!-- id: x -->\n`), (error) => error instanceof TodoError && /Malformed to-do id/.test(error.message));
  assert.throws(() => parseList(`${header}\n- [ ] ok\nnot markdown\n`), (error) => error instanceof TodoError && error.exitCode === 4);
});
