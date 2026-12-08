// The Markdown store shared by the To-do panel and todo.mjs. All mutations go
// through mutate(): one lock, one parse, one atomic replace.
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const HEADER = /^<!-- over9k-todos: v1 ([A-Za-z0-9_-]+) -->$/;
const ITEM = /^- \[([ x])\] (.*)$/;
const DATE = /^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?$/;

export class TodoError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "TodoError";
    this.exitCode = exitCode;
  }
}

export const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
export const encodeIdentity = (identity) => Buffer.from(identity, "utf8").toString("base64url");
export const decodeIdentity = (encoded) => Buffer.from(encoded, "base64url").toString("utf8");

export function dataDir(env = process.env) {
  const base = env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local", "share");
  return path.join(base, "over9k", "todos");
}

export function slugForIdentity(identity) {
  let base = path.basename(identity);
  if (base === ".git") base = path.basename(path.dirname(identity));
  return base.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
}

export function filenameForIdentity(identity) {
  return `${slugForIdentity(identity)}-${sha256(identity)}.md`;
}

function headerFor(identity) {
  return `<!-- over9k-todos: v1 ${encodeIdentity(identity)} -->`;
}

function validWhen(value) {
  if (!DATE.test(value)) return false;
  const [day, time] = value.split(" ");
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return false;
  if (!time) return true;
  const [h, min] = time.split(":").map(Number);
  return h >= 0 && h < 24 && min >= 0 && min < 60;
}

export function cleanText(value) {
  const text = String(value ?? "").replace(/\r?\n/g, " ").replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;").trim();
  if (!text) throw new TodoError("A to-do needs text.", 2);
  return text;
}

function parseItem(line) {
  const match = ITEM.exec(line);
  if (!match) throw new TodoError(`Malformed to-do line: ${line}`, 4);
  let text = match[2];
  let doneOn = null;
  let due = null;
  let found = / <!-- done: ([^>]*) -->$/.exec(text);
  if (found) {
    doneOn = found[1];
    if (!validWhen(doneOn)) throw new TodoError(`Malformed done time: ${doneOn}`, 4);
    text = text.slice(0, found.index);
  }
  found = / <!-- due: ([^>]*) -->$/.exec(text);
  if (found) {
    due = found[1];
    if (!validWhen(due)) throw new TodoError(`Malformed due time: ${due}`, 4);
    text = text.slice(0, found.index);
  }
  if (text.includes("<!--") || text.includes("-->")) throw new TodoError("Malformed to-do comments.", 4);
  text = text.trim();
  if (!text) throw new TodoError("A to-do has no text.", 4);
  return { done: match[1] === "x", text, due, doneOn };
}

export function parseList(raw, expectedIdentity = null) {
  const source = String(raw ?? "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const match = HEADER.exec(lines[0] ?? "");
  if (!match) throw new TodoError("Malformed list: the project identity header is missing.", 4);
  const identity = decodeIdentity(match[1]);
  if (expectedIdentity !== null && identity !== expectedIdentity) {
    throw new TodoError("The list belongs to another project; refusing to read or write it.", 4);
  }
  const items = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    if (!line.startsWith("- [")) throw new TodoError(`Malformed list line: ${line}`, 4);
    items.push(parseItem(line));
  }
  return { identity, items };
}

export function serializeList(identity, items) {
  const lines = [headerFor(identity)];
  for (const item of items) {
    const done = item.done ? "x" : " ";
    lines.push(`- [${done}] ${item.text}${item.due ? ` <!-- due: ${item.due} -->` : ""}${item.done && item.doneOn ? ` <!-- done: ${item.doneOn} -->` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function canonical(folder) {
  try {
    return await fs.realpath(folder);
  } catch {
    throw new TodoError(`Project folder does not exist: ${folder}`, 2);
  }
}

async function commonDir(folder) {
  try {
    const { stdout } = await run("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return await canonical(stdout.trim());
  } catch (error) {
    const message = String(error?.stderr || error?.message || error);
    if (/not a git repository/i.test(message)) return folder;
    if (error?.code === "ENOENT") throw new TodoError("Git is required to identify a project; it was not found.", 74);
    throw new TodoError(`Could not resolve the Git common directory: ${message.trim()}`, 74);
  }
}

export async function resolveProject(folder = process.cwd(), dir = dataDir()) {
  const canonicalFolder = await canonical(folder);
  const identity = await commonDir(canonicalFolder);
  return { folder: canonicalFolder, identity, slug: slugForIdentity(identity), file: filenameForIdentity(identity), path: path.join(dir, filenameForIdentity(identity)), dataDir: dir };
}

export async function resolveIdentity(identity, dir = dataDir()) {
  const canonicalIdentity = await canonical(identity);
  return { identity: canonicalIdentity, slug: slugForIdentity(canonicalIdentity), file: filenameForIdentity(canonicalIdentity), path: path.join(dir, filenameForIdentity(canonicalIdentity)), dataDir: dir };
}

async function acquire(file, timeout = Number(process.env.OVER9K_TODOS_LOCK_TIMEOUT_MS) || 5000) {
  const lock = `${file}.lock`;
  const started = Date.now();
  for (;;) {
    try {
      const handle = await fs.open(lock, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      return { lock, handle };
    } catch (error) {
      if (error.code !== "EEXIST") throw new TodoError(`Could not lock the list: ${error.message}`, 75);
      if (Date.now() - started >= timeout) throw new TodoError(`Another to-do write is in progress (lock: ${lock}).`, 75);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function release(lock, handle) {
  try { await handle.close(); } catch {}
  try { await fs.rm(lock, { force: true }); } catch {}
}

async function atomicWrite(file, text) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temp, "wx", 0o600);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temp, file);
  } catch (error) {
    if (handle) try { await handle.close(); } catch {}
    try { await fs.rm(temp, { force: true }); } catch {}
    throw new TodoError(`Could not replace the list atomically: ${error.message}`, 74);
  }
}

async function readRaw(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new TodoError(`Could not read the list: ${error.message}`, 74);
  }
}

export async function readList(project) {
  const raw = await readRaw(project.path);
  if (raw === null) return { ...project, raw: null, rawHash: null, items: [] };
  const { items } = parseList(raw, project.identity);
  return { ...project, raw, rawHash: sha256(raw), items };
}

export async function listAll(dir = dataDir()) {
  let names = [];
  try {
    names = (await fs.readdir(dir)).filter((name) => name.endsWith(".md")).sort();
  } catch (error) {
    if (error.code !== "ENOENT") throw new TodoError(`Could not read ${dir}: ${error.message}`, 74);
  }
  const projects = [];
  const malformed = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const raw = await fs.readFile(file, "utf8");
      const { identity, items } = parseList(raw);
      if (filenameForIdentity(identity) !== name) throw new TodoError("The list's filename does not match its stored project identity.", 4);
      projects.push({ identity, slug: slugForIdentity(identity), file: name, rawHash: sha256(raw), items });
    } catch (error) {
      malformed.push({ file: name, error: error.message });
    }
  }
  const counts = new Map();
  for (const project of projects) counts.set(project.identity, (counts.get(project.identity) ?? 0) + 1);
  for (const project of projects.filter((p) => counts.get(p.identity) > 1)) {
    malformed.push({ file: project.file, error: "The same project identity is stored in more than one file." });
  }
  return { dataDir: dir, projects: projects.filter((p) => counts.get(p.identity) === 1), malformed };
}

export async function mutate(project, change, expected) {
  await fs.mkdir(project.dataDir, { recursive: true, mode: 0o700 });
  const { lock, handle } = await acquire(project.path);
  try {
    const raw = await readRaw(project.path);
    const before = raw === null ? null : sha256(raw);
    if (expected !== undefined && before !== expected) {
      throw new TodoError("The list changed since it was read; refresh and try again.", 3);
    }
    const parsed = raw === null ? { identity: project.identity, items: [] } : parseList(raw, project.identity);
    const items = change(parsed.items.map((item) => ({ ...item })));
    const text = serializeList(project.identity, items);
    await atomicWrite(project.path, text);
    return { ...project, raw: text, rawHash: sha256(text), items };
  } finally {
    await release(lock, handle);
  }
}

export function itemAt(items, selector) {
  if (/^\d+$/.test(selector)) {
    const index = Number(selector) - 1;
    if (index >= 0 && index < items.length) return index;
    throw new TodoError(`No item ${selector}.`, 2);
  }
  const index = items.findIndex((item) => item.text === selector);
  if (index >= 0) return index;
  throw new TodoError(`No item with that exact text: ${selector}`, 2);
}

export async function add(project, text, due = null, expected) {
  const value = cleanText(text);
  const when = due === "" ? null : due;
  if (when !== null && !validWhen(when)) throw new TodoError(`Malformed due time: ${when}`, 2);
  return mutate(project, (items) => [...items, { done: false, text: value, due: when, doneOn: null }], expected);
}

export async function tick(project, selector, done, expected) {
  return mutate(project, (items) => {
    const index = itemAt(items, selector);
    items[index] = { ...items[index], done, doneOn: done ? stamp() : null };
    return items;
  }, expected);
}

export async function edit(project, selector, text, due, expected) {
  const value = cleanText(text);
  const when = due === "" ? null : due;
  if (when !== undefined && when !== null && !validWhen(when)) throw new TodoError(`Malformed due time: ${when}`, 2);
  return mutate(project, (items) => {
    const index = itemAt(items, selector);
    items[index] = { ...items[index], text: value, due: due === undefined ? items[index].due : when };
    return items;
  }, expected);
}

export async function remove(project, selector, expected) {
  return mutate(project, (items) => {
    items.splice(itemAt(items, selector), 1);
    return items;
  }, expected);
}

export async function clear(project, expected) {
  return mutate(project, (items) => items.filter((item) => !item.done), expected);
}
