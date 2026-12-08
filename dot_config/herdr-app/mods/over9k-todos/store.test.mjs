import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { add, listAll, parseList, readList, resolveProject, serializeList, TodoError } from "./store.mjs";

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
    const child = spawn(cli, args, { cwd, env: { ...process.env, XDG_DATA_HOME: xdg, ...extraEnv } });
    let stdout = "", stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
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
  assert.ok(a.path.startsWith(xdg));
  assert.ok(!a.path.startsWith(main));

  await add(a, "from the main checkout");
  assert.equal((await readList(b)).items[0].text, "from the main checkout");
});

test("a non-Git folder still has one canonical identity", async (t) => {
  const root = await temp(t), folder = path.join(root, "plain");
  await fs.mkdir(folder);
  const a = await resolveProject(folder, path.join(root, "data"));
  const b = await resolveProject(folder, path.join(root, "data"));
  assert.equal(a.identity, folder);
  assert.equal(a.path, b.path);
});

test("repositories with colliding folder names get different identities and files", async (t) => {
  const root = await temp(t), dir = path.join(root, "data", "over9k", "todos");
  const one = await repo(path.join(root, "one"), "same-name");
  const two = await repo(path.join(root, "two"), "same-name");
  const a = await resolveProject(one, dir), b = await resolveProject(two, dir);
  assert.notEqual(a.identity, b.identity);
  assert.notEqual(a.path, b.path);
  assert.equal(a.slug, b.slug);
  await add(a, "one");
  await add(b, "two");
  assert.deepEqual((await readList(a)).items.map((item) => item.text), ["one"]);
  assert.deepEqual((await readList(b)).items.map((item) => item.text), ["two"]);
});

test("a stored identity that does not match the project is refused", async (t) => {
  const root = await temp(t), dir = path.join(root, "data", "over9k", "todos");
  const folder = await repo(root);
  const project = await resolveProject(folder, dir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(project.path, serializeList("/some/other/.git", [{ done: false, text: "wrong", due: null, doneOn: null }]));
  const before = await fs.readFile(project.path, "utf8");
  await assert.rejects(() => readList(project), /another project/i);
  await assert.rejects(() => add(project, "must not be written"), /another project/i);
  assert.equal(await fs.readFile(project.path, "utf8"), before);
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
  const writers = Array.from({ length: 20 }, (_, i) => runCli(["add", `task ${i}`, "--project", folder], { xdg }));
  const results = await Promise.all(writers);
  finished = true;
  await reader;
  assert.deepEqual(results.map((result) => result.code), Array(20).fill(0));
  assert.deepEqual(readErrors, []);
  const list = await readList(project);
  assert.equal(list.items.length, 20);
  assert.deepEqual(new Set(list.items.map((item) => item.text)), new Set(Array.from({ length: 20 }, (_, i) => `task ${i}`)));
  const names = await fs.readdir(dir);
  assert.ok(!names.some((name) => name.endsWith(".lock") || name.endsWith(".tmp")));
});

test("concurrent tick, edit and delete operations do not lose or truncate items", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  for (let i = 0; i < 10; i++) await add(project, `task ${i}`);

  const ticks = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["done", `task ${i}`, "--project", folder], { xdg })));
  assert.deepEqual(ticks.map((result) => result.code), Array(10).fill(0));
  assert.ok((await readList(project)).items.every((item) => item.done));

  const edits = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["edit", `task ${i}`, `edited ${i}`, "--project", folder], { xdg })));
  assert.deepEqual(edits.map((result) => result.code), Array(10).fill(0));
  assert.deepEqual(new Set((await readList(project)).items.map((item) => item.text)), new Set(Array.from({ length: 10 }, (_, i) => `edited ${i}`)));

  const deletes = await Promise.all(Array.from({ length: 10 }, (_, i) => runCli(["rm", `edited ${i}`, "--project", folder], { xdg })));
  assert.deepEqual(deletes.map((result) => result.code), Array(10).fill(0));
  assert.deepEqual((await readList(project)).items, []);
});

test("a due date is set by add and removed by edit", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), folder = await repo(root), project = await resolveProject(folder, path.join(xdg, "over9k", "todos"));
  await add(project, "dated", "2026-12-10 15:00");
  assert.equal((await readList(project)).items[0].due, "2026-12-10 15:00");
  const result = await runCli(["edit", "1", "dated", "--due", "", "--project", folder], { xdg });
  assert.equal(result.code, 0);
  assert.equal((await readList(project)).items[0].due, null);
});

test("a held lock fails clearly instead of writing unsafely", async (t) => {
  const root = await temp(t), xdg = path.join(root, "data"), dir = path.join(xdg, "over9k", "todos");
  const folder = await repo(root), project = await resolveProject(folder, dir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(`${project.path}.lock`, "held\n");
  const result = await runCli(["add", "must not land", "--project", folder], { xdg, extraEnv: { OVER9K_TODOS_LOCK_TIMEOUT_MS: "40" } });
  assert.equal(result.code, 75);
  assert.match(result.stderr, /Another to-do write is in progress/i);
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

test("parseList reports the malformed line without discarding the file", () => {
  assert.throws(() => parseList("<!-- over9k-todos: v1 eA -->\n- [ ] ok\nnot markdown\n"), (error) => error instanceof TodoError && error.exitCode === 4);
});
