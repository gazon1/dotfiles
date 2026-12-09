#!/usr/bin/env node
// The local Over9k To-do CLI. Invoke this file by its installed absolute path;
// it does not install a wrapper and does not touch agent configuration.
import process from "node:process";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import { add, clear, dataDir, edit, listAll, readList, remove, removeMany, resolveIdentity, resolveProject, tick, tickMany, TodoError } from "./store.mjs";

const VERSION = "1.1.0";
const SELF = fileURLToPath(import.meta.url);
const HELP = `Over9k To-do, local Markdown lists under ${dataDir()}

Usage: todo.mjs [options] <command> [arguments]

Commands:
  list                 show this project's list
  list --all           show every valid project list
  add <text>           add a to-do (--due "YYYY-MM-DD[ HH:MM]")
  done <id|n|text>     mark one done (id is unambiguous)
  undo <id|n|text>     mark one open
  done-many <ids...>   mark several done atomically
  undo-many <ids...>   mark several open atomically
  edit <id|n|text> <text> reword one (--due sets or clears its due date)
  rm <id|n|text>       delete one
  rm-many <ids...>     delete several atomically
  clear                delete every completed to-do
  info                 show the resolved project identity and file
  identity             show canonical project identity (for agent matching)

Options:
  -p, --project <dir>  project folder (default: current folder)
      --identity <id>  exact canonical identity from list --json
      --all            all projects (list only)
      --expect <hash>  only mutate if the file still has this hash
      --due <when>     due date for add/edit ("" removes it on edit)
      --json           machine-readable output
      --                   stop option parsing

To-do data lives outside the project. Mutations run under flock and replace the
Markdown file atomically; a concurrent or malformed list fails instead of
being overwritten.`;

function parse(argv) {
  const opts = { json: false, all: false, locked: false, project: null, identity: null, expect: undefined, due: undefined };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") { rest.push(...argv.slice(i + 1)); break; }
    if (arg === "--json") opts.json = true;
    else if (arg === "--all") opts.all = true;
    else if (arg === "--locked") opts.locked = true;
    else if (arg === "-p" || arg === "--project") opts.project = argv[++i] ?? (() => { throw new TodoError(`${arg} needs a folder.`, 2); })();
    else if (arg === "--identity") opts.identity = argv[++i] ?? (() => { throw new TodoError("--identity needs a value.", 2); })();
    else if (arg === "--expect") {
      const value = argv[++i] ?? (() => { throw new TodoError("--expect needs a value.", 2); })();
      opts.expect = value === "missing" ? null : value;
    } else if (arg === "--due") opts.due = argv[++i] ?? (() => { throw new TodoError("--due needs a value.", 2); })();
    else if (arg === "--version" || arg === "-V") rest.push("version");
    else if (arg === "--help" || arg === "-h") rest.push("help");
    else if (arg.startsWith("-") && !rest.length) throw new TodoError(`Unknown option: ${arg}`, 2);
    else rest.push(arg);
  }
  return { opts, command: rest[0] ?? "list", args: rest.slice(1) };
}

async function project(opts) {
  if (opts.all) throw new TodoError("--all only works with list.", 2);
  if (opts.identity && opts.project) throw new TodoError("Use --project or --identity, not both.", 2);
  return opts.identity ? resolveIdentity(opts.identity) : resolveProject(opts.project ?? process.cwd());
}

function runLocked(target) {
  const wait = process.env.OVER9K_TODOS_LOCK_WAIT_SECONDS || "5";
  const args = process.argv.slice(2);
  const stop = args.indexOf("--");
  if (stop >= 0) args.splice(stop, 0, "--locked"); else args.push("--locked");
  const child = spawnSync("flock", ["-F", "-w", wait, "-E", "75", `${target.path}.lock`, process.execPath, SELF, ...args], {
    stdio: ["ignore", "inherit", "pipe"],
    encoding: "utf8",
  });
  if (child.error?.code === "ENOENT") throw new TodoError("flock is required for safe To-do writes; it was not found.", 75);
  if (child.error) throw new TodoError(`Could not start flock: ${child.error.message}`, 75);
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.status === 75 && !child.stderr?.trim()) console.error("todo: another to-do write holds the flock lock.");
  process.exitCode = child.status ?? 75;
}

function printList(result, json) {
  const shown = { ...result, items: result.items.map((item, index) => ({ number: index + 1, ...item })) };
  if (json) return console.log(JSON.stringify(shown));
  console.log(result.path);
  if (!shown.items.length) return console.log("No to-dos.");
  for (const item of shown.items) {
    const mark = item.done ? "x" : " ";
    const when = item.doneOn ? ` (done ${item.doneOn})` : item.due ? ` (due ${item.due})` : "";
    console.log(`${String(item.number).padStart(3)}. [${mark}] ${item.text}${when}  ${item.id}`);
  }
}

function printAll(result, json) {
  if (json) return console.log(JSON.stringify(result));
  if (!result.projects.length) console.log("No project lists.");
  for (const entry of result.projects) {
    console.log(`\n${entry.slug}  ${entry.identity}`);
    if (!entry.items.length) console.log("  No to-dos.");
    entry.items.forEach((item, index) => console.log(`  ${String(index + 1).padStart(3)}. [${item.done ? "x" : " "}] ${item.text}${item.doneOn ? ` (done ${item.doneOn})` : item.due ? ` (due ${item.due})` : ""}  ${item.id}`));
  }
  for (const entry of result.malformed) console.error(`skipped ${entry.file}: ${entry.error}`);
}

function printMutation(result, json, message) {
  if (json) return console.log(JSON.stringify({ path: result.path, identity: result.identity, rawHash: result.rawHash, items: result.items }));
  console.log(message);
}

async function main() {
  const { opts, command, args } = parse(process.argv.slice(2));
  if (command === "version") return console.log(VERSION);
  if (command === "help") return console.log(HELP);
  if (command === "identity") {
    const target = await project(opts);
    const answer = { folder: target.folder, identity: target.identity, identityPath: target.identityPath, git: target.git };
    return console.log(opts.json ? JSON.stringify(answer) : `${answer.identity}${answer.git ? " (git)" : ""}`);
  }
  if (command === "list" || command === "ls") {
    if (opts.all) return printAll(await listAll(), opts.json);
    return printList(await readList(await project(opts)), opts.json);
  }
  if (command === "info") return printList(await readList(await project(opts)), opts.json);

  const target = await project(opts);
  if (!opts.locked) {
    await fs.mkdir(target.dataDir, { recursive: true, mode: 0o700 });
    return runLocked(target);
  }
  if (command === "add") {
    const text = args.join(" ");
    if (!text) throw new TodoError("Usage: todo.mjs add [--due WHEN] <text>", 2);
    return printMutation(await add(target, text, opts.due ?? null, opts.expect), opts.json, `Added: ${text}`);
  }
  if (command === "done" || command === "check" || command === "undo" || command === "uncheck") {
    const selector = args.join(" ");
    if (!selector) throw new TodoError(`Usage: todo.mjs ${command} <id|n|text>`, 2);
    const done = command === "done" || command === "check";
    return printMutation(await tick(target, selector, done, opts.expect), opts.json, `${done ? "Done" : "Open"}: ${selector}`);
  }
  if (command === "done-many" || command === "check-many" || command === "undo-many" || command === "uncheck-many") {
    if (!args.length) throw new TodoError(`Usage: todo.mjs ${command} <ids...>`, 2);
    const done = command === "done-many" || command === "check-many";
    return printMutation(await tickMany(target, args, done, opts.expect), opts.json, `${done ? "Done" : "Open"}: ${args.length} items`);
  }
  if (command === "edit" || command === "reword") {
    const [selector, ...words] = args;
    const text = words.join(" ");
    if (!selector || !text) throw new TodoError("Usage: todo.mjs edit <id|n|text> <new text>", 2);
    return printMutation(await edit(target, selector, text, opts.due, opts.expect), opts.json, `Now: ${text}`);
  }
  if (command === "rm" || command === "delete") {
    const selector = args.join(" ");
    if (!selector) throw new TodoError("Usage: todo.mjs rm <id|n|text>", 2);
    return printMutation(await remove(target, selector, opts.expect), opts.json, `Removed: ${selector}`);
  }
  if (command === "rm-many" || command === "delete-many") {
    if (!args.length) throw new TodoError(`Usage: todo.mjs ${command} <ids...>`, 2);
    return printMutation(await removeMany(target, args, opts.expect), opts.json, `Removed: ${args.length} items`);
  }
  if (command === "clear") return printMutation(await clear(target, opts.expect), opts.json, "Removed completed to-dos.");
  throw new TodoError(`Unknown command: ${command}`, 2);
}

try {
  await main();
} catch (error) {
  console.error(`todo: ${error instanceof TodoError ? error.message : error?.stack ?? error}`);
  process.exitCode = error instanceof TodoError ? error.exitCode : 1;
}
