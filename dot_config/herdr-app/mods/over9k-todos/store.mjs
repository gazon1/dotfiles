// The Markdown store shared by the To-do panel and todo.mjs. All mutations go
// through mutate(): one lock, one parse, one atomic replace.
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validStorageDate } from "./date.js";

const run = promisify(execFile);
const HEADER = /^<!-- over9k-todos: v1 ([A-Za-z0-9_-]+) -->$/;
const ITEM = /^- \[([ x])\] (.*)$/;
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const PROJECT = /^(git|dir):([A-Za-z0-9_-]+):(\d+):(\d+):(\d+)$/;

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

function projectLocation(identity) {
  const match = PROJECT.exec(identity);
  return match ? { kind: match[1], path: decodeIdentity(match[2]), dev: BigInt(match[3]), ino: BigInt(match[4]), birthtime: BigInt(match[5]) } : null;
}

function projectIdentity(kind, location, stats) {
  return `${kind}:${encodeIdentity(location)}:${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;
}

export function dataDir(env = process.env) {
  const base = env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local", "share");
  return path.join(base, "over9k", "todos");
}

export function slugForIdentity(identity) {
  const location = projectLocation(identity)?.path ?? identity;
  let base = path.basename(location);
  if (base === ".git") base = path.basename(path.dirname(location));
  return base.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
}

export function filenameForIdentity(identity) {
  return `${slugForIdentity(identity)}-${sha256(identity)}.md`;
}

function headerFor(identity) {
  return `<!-- over9k-todos: v1 ${encodeIdentity(identity)} -->`;
}

export function cleanText(value) {
  const text = String(value ?? "").replace(/\r?\n/g, " ").replace(/<!--/g, "&lt;!--").replace(/-->/g, "--&gt;").trim();
  if (!text) throw new TodoError("A to-do needs text.", 2);
  return text;
}

function legacyId(identity, index, item) {
  return `legacy-${sha256(`${identity}\0${index}\0${item.text}\0${item.doneOn ?? ""}`).slice(0, 32)}`;
}

function parseItem(line, identity, index) {
  const match = ITEM.exec(line);
  if (!match) throw new TodoError(`Malformed to-do line: ${line}`, 4);
  let text = match[2];
  let id = null;
  let doneOn = null;
  let due = null;
  for (let found; (found = / <!-- (id|due|done): ([^>]*) -->$/.exec(text));) {
    const [, key, value] = found;
    if (key === "id") {
      if (id !== null) throw new TodoError("Malformed to-do: duplicate id.", 4);
      if (!ID.test(value)) throw new TodoError(`Malformed to-do id: ${value}`, 4);
      id = value;
    } else if (key === "due") {
      if (due !== null) throw new TodoError("Malformed to-do: duplicate due time.", 4);
      if (!validStorageDate(value)) throw new TodoError(`Malformed due time: ${value}`, 4);
      due = value;
    } else {
      if (doneOn !== null) throw new TodoError("Malformed to-do: duplicate done time.", 4);
      if (!validStorageDate(value)) throw new TodoError(`Malformed done time: ${value}`, 4);
      doneOn = value;
    }
    text = text.slice(0, found.index);
  }
  if (text.includes("<!--") || text.includes("-->")) throw new TodoError("Malformed to-do comments.", 4);
  text = text.trim();
  if (!text) throw new TodoError("A to-do has no text.", 4);
  const item = { done: match[1] === "x", text, due, doneOn };
  return { id: id ?? legacyId(identity, index, item), ...item };
}

export function parseList(raw, expectedIdentity = null) {
  const source = String(raw ?? "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const match = HEADER.exec(lines[0] ?? "");
  if (!match) throw new TodoError("Malformed list: the project identity header is missing.", 4);
  const identity = decodeIdentity(match[1]);
  if (!projectLocation(identity)) throw new TodoError("Unsupported or legacy project identity; refusing to read the list.", 4);
  if (expectedIdentity !== null && identity !== expectedIdentity) {
    throw new TodoError("The list belongs to another project; refusing to read or write it.", 4);
  }
  const items = [];
  const ids = new Set();
  for (const [index, line] of lines.slice(1).entries()) {
    if (!line) continue;
    if (!line.startsWith("- [")) throw new TodoError(`Malformed list line: ${line}`, 4);
    const item = parseItem(line, identity, index);
    if (ids.has(item.id)) throw new TodoError(`Malformed list: duplicate id ${item.id}.`, 4);
    ids.add(item.id);
    items.push(item);
  }
  return { identity, items };
}

export function serializeList(identity, items) {
  const lines = [headerFor(identity)];
  for (const item of items) {
    const done = item.done ? "x" : " ";
    lines.push(`- [${done}] ${item.text} <!-- id: ${item.id} -->${item.due ? ` <!-- due: ${item.due} -->` : ""}${item.done && item.doneOn ? ` <!-- done: ${item.doneOn} -->` : ""}`);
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
    return { path: await canonical(stdout.trim()), git: true };
  } catch (error) {
    const message = String(error?.stderr || error?.message || error);
    if (/not a git repository/i.test(message)) return { path: folder, git: false };
    if (error?.code === "ENOENT") throw new TodoError("Git is required to identify a project; it was not found.", 74);
    throw new TodoError(`Could not resolve the Git common directory: ${message.trim()}`, 74);
  }
}

export async function resolveProject(folder = process.cwd(), dir = dataDir()) {
  const canonicalFolder = await canonical(folder);
  const project = await commonDir(canonicalFolder);
  const stats = await fs.stat(project.path, { bigint: true });
  const identity = projectIdentity(project.git ? "git" : "dir", project.path, stats);
  return { folder: canonicalFolder, identity, identityPath: project.path, git: project.git, slug: slugForIdentity(identity), file: filenameForIdentity(identity), path: path.join(dir, filenameForIdentity(identity)), dataDir: dir };
}

async function liveIdentity(identity) {
  const location = projectLocation(identity);
  if (!location) throw new TodoError("Unsupported or legacy project identity; refusing to use it.", 4);
  let stats;
  try { stats = await fs.stat(location.path, { bigint: true }); }
  catch { throw new TodoError("The project identity is stale: its filesystem object is gone.", 4); }
  if (stats.dev !== location.dev || stats.ino !== location.ino || stats.birthtimeNs !== location.birthtime) throw new TodoError("The project identity is stale: the filesystem object changed.", 4);
  if (location.kind === "git") {
    let common;
    try {
      const result = await run("git", ["-C", location.path, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
      common = await canonical(result.stdout.trim());
    } catch { throw new TodoError("The project identity is stale: its Git common directory is no longer valid.", 4); }
    if (common !== location.path) throw new TodoError("The project identity is stale: it no longer names the same Git common directory.", 4);
  } else {
    try {
      await run("git", ["-C", location.path, "rev-parse", "--is-inside-work-tree"]);
      throw new TodoError("The project identity is stale: a non-Git project became a Git working tree.", 4);
    } catch (error) {
      if (error instanceof TodoError) throw error;
      if (error?.code === "ENOENT") throw new TodoError("Git is required to verify a non-Git project identity.", 74);
      if (!/not a git repository/i.test(String(error?.stderr || error?.message || ""))) throw new TodoError("The project identity could not be verified as non-Git.", 4);
    }
  }
  return location;
}

export async function resolveIdentity(identity, dir = dataDir()) {
  const location = await liveIdentity(identity);
  return { identity, identityPath: location.path, git: location.kind === "git", slug: slugForIdentity(identity), file: filenameForIdentity(identity), path: path.join(dir, filenameForIdentity(identity)), dataDir: dir };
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

async function assertLocked(file) {
  const lock = path.resolve(`${file}.lock`);
  let info, locks;
  try {
    info = await fs.stat(lock, { bigint: true });
    locks = await fs.readFile("/proc/locks", "utf8");
  } catch (error) {
    throw new TodoError(`Could not verify the To-do flock: ${error.message}`, 75);
  }
  const major = ((info.dev >> 8n) & 0xfffn) | ((info.dev >> 32n) & ~0xfffn);
  const minor = (info.dev & 0xffn) | ((info.dev >> 12n) & ~0xfffn);
  for (const line of locks.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields[1] !== "FLOCK" || fields[3] !== "WRITE" || Number(fields[4]) !== process.pid) continue;
    const [lockMajor, lockMinor, inode] = fields[5]?.split(":") ?? [];
    if (Number.parseInt(lockMajor, 16) === Number(major) && Number.parseInt(lockMinor, 16) === Number(minor) && BigInt(inode) === info.ino) return;
  }
  throw new TodoError("A task mutation must run in the process that holds the flock for this list.", 75);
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
      await liveIdentity(identity);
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
  await assertLocked(project.path);
  await liveIdentity(project.identity);
  await fs.mkdir(project.dataDir, { recursive: true, mode: 0o700 });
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
}

export function itemAt(items, selector) {
  const id = items.findIndex((item) => item.id === selector);
  if (id >= 0) return id;
  if (/^\d+$/.test(selector)) {
    const index = Number(selector) - 1;
    if (index >= 0 && index < items.length) return index;
    throw new TodoError(`No item ${selector}.`, 2);
  }
  const matching = items.map((item, index) => (item.text === selector ? index : -1)).filter((index) => index >= 0);
  if (matching.length === 1) return matching[0];
  if (matching.length > 1) throw new TodoError("That text belongs to more than one item; use its id.", 2);
  throw new TodoError(`No item with that exact text: ${selector}`, 2);
}

function itemIndexes(items, selectors) {
  if (!selectors.length) throw new TodoError("Choose at least one item.", 2);
  const indexes = new Set();
  for (const selector of selectors) {
    const index = itemAt(items, selector);
    if (indexes.has(index)) throw new TodoError(`Duplicate item selector: ${selector}`, 2);
    indexes.add(index);
  }
  return indexes;
}

export async function add(project, text, due = null, expected) {
  const value = cleanText(text);
  const when = due === "" ? null : due;
  if (when !== null && !validStorageDate(when)) throw new TodoError(`Malformed due time: ${when}`, 2);
  return mutate(project, (items) => [...items, { id: randomUUID(), done: false, text: value, due: when, doneOn: null }], expected);
}

export async function tick(project, selector, done, expected) {
  return mutate(project, (items) => {
    const index = itemAt(items, selector);
    if (done === items[index].done) return items;
    items[index] = { ...items[index], done, doneOn: done ? stamp() : null };
    return items;
  }, expected);
}

export async function tickMany(project, selectors, done, expected) {
  return mutate(project, (items) => {
    for (const index of itemIndexes(items, selectors)) {
      if (items[index].done === done) continue;
      items[index] = { ...items[index], done, doneOn: done ? stamp() : null };
    }
    return items;
  }, expected);
}

export async function edit(project, selector, text, due, expected) {
  const value = cleanText(text);
  const when = due === "" ? null : due;
  if (when !== undefined && when !== null && !validStorageDate(when)) throw new TodoError(`Malformed due time: ${when}`, 2);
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

export async function removeMany(project, selectors, expected) {
  return mutate(project, (items) => {
    const indexes = itemIndexes(items, selectors);
    return items.filter((_, index) => !indexes.has(index));
  }, expected);
}

export async function clear(project, expected) {
  return mutate(project, (items) => items.filter((item) => !item.done), expected);
}
