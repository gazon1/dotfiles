// What the panel does to files, and how its menu and dialogs ask for it.
//
// A menu or a dialog is a short-lived copy of this mod: it is gone before a program it started
// could answer. So it leaves a request in shared state, and the panel, which stays, takes it,
// runs it and reports what went wrong. A request is one of:
//   { op: "move",    root, on, from, to }   paths under root; a rename is a move in place
//   { op: "copy",    root, on, from, dir }  a duplicate next to the original, named as Finder names it
//   { op: "make",    root, on, to, dir }    a new, empty file at `to`, or (dir) a new folder
//   { op: "trash",   root, on, from }
//   { op: "restore", root, on, trashed, to }   out of the Trash again; trashed is absolute
//   { op: "add",     root, on, to, sources }   copies of files from elsewhere on this Mac (absolute
//                                              paths) into the folder `to`: a drop from Finder
//   { op: "paste",   root, on, to }         the same, for the files on the clipboard
//   { op: "pick",    root, on, to }         the same, for files the person picks: the panel opens
//                                           the system's file picker when it takes this
//   { op: "clip",    root, on, from }       onto the clipboard, as a file Finder can paste
//   { op: "open",    app, path, on, dir, repo? }  an external-apps.js choice for an absolute path
// `undo: true` on a request marks the reverse of an earlier one (main.js): it only changes the toast.

import { appHome, exec, focused, panes, readTextFile, run, shared, setShared, window } from "herdr";
import * as external from "./external-apps.js";

const KEY = "file-explorer.request";
// A request older than this was left by a window that closed before taking it.
const FRESH = 10000;

// The shell of the file operations is a file of its own, in scripts/: it is read when it is
// first needed and kept, so that it can be read, checked and changed as shell, and not as a
// string in this file.
const scripts = {};
async function script(name) {
  if (!scripts[name]) {
    const text = await readTextFile(appHome() + "/mods/file-explorer/scripts/" + name + ".sh");
    if (!text) throw new Error("The script " + name + ".sh is not there");
    scripts[name] = text;
  }
  return scripts[name];
}

export const join = (dir, name) => (dir ? `${dir}/${name}` : name);
// A path under an absolute folder: a root of `/` would give `//x` (Herdr's Files, 0.1.19).
export const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
export const parent = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const base = (path) => path.slice(path.lastIndexOf("/") + 1);
export const within = (path, dir) => path === dir || path.startsWith(`${dir}/`);

// The editor and diff viewer each keep one pane per tab and read a request from shared state.
export function openPane(mod, tab, request) {
  if (!tab) return;
  const selected = focused()?.pane, here = panes().filter(p => p.tab === tab);
  const existing = here.find(p => p.mod === mod), beside = here.find(p => p.pane === selected) ?? here[0];
  if (!beside) return;
  setShared(`${mod}.open`, { ...request, tab, at: Date.now() });
  if (existing) run("pane.focus", { pane: existing.pane });
  else run("pane.split", { pane: beside.pane, direction: "right", mod, props: { tab } });
}

export function request(r) {
  setShared(KEY, { ...r, at: Date.now() });
}

export const waiting = () => Boolean(shared(KEY));

// The waiting request, taken: nobody else gets it.
export function take() {
  const r = shared(KEY);
  if (!r) return null;
  setShared(KEY, null);
  return Date.now() - (r.at ?? 0) < FRESH ? r : null;
}

// Why a name can't be used: null when it can, "" when there is nothing to say yet.
export function nameError(name) {
  if (!name) return "";
  if (name === "." || name === "..") return "That name is reserved";
  if (name.includes("/")) return "A name can't contain a slash";
  if (/[\x00-\x1f\x7f]/.test(name)) return "A name can't contain control characters";
  return null;
}

// A big folder takes a while to copy; this is the most `exec` allows.
const COPY_TIMEOUT = 600000;

// How a duplicate of `name` is named: { stem, ext, n }, for COPY. "a.txt" gives "a copy.txt",
// and "a copy.txt" gives "a copy 2.txt". A folder, like a dotfile, is all name.
export function copyName(name, dir) {
  const dot = dir ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  const again = /^(.+) copy(?: (\d+))?$/.exec(stem);
  return again ? { stem: again[1], ext, n: Number(again[2] ?? 1) + 1 } : { stem, ext, n: 1 };
}

// Where `trash -v` says it put the file: the line is `# Moved "<from>" to "<where>"`.
function trashedPath(out) {
  const line = out.split("\n").find((l) => l.startsWith('# Moved "') && l.endsWith('"')) ?? "";
  const at = line.lastIndexOf('" to "');
  const path = at < 0 ? "" : line.slice(at + 6, -1);
  return path.startsWith("/") ? path : null;
}

// The Trash and Finder clipboard use macOS APIs.
export const canTrash = (on) => !on && window()?.platform === "macos";
export const canShare = canTrash;

// Files on the clipboard, as Finder puts them there and takes them: `write <path>…` replaces
// what it holds, anything else prints the paths it holds as JSON. Text is not enough for this,
// and AppKit is reached through `osascript`, which asks no other app for anything.
const CLIP = 'ObjC.import("AppKit"); function run(argv) { const pb = $.NSPasteboard.generalPasteboard; '
  + 'if (argv[0] === "write") { pb.clearContents; const urls = $.NSMutableArray.alloc.init; '
  + 'for (const p of argv.slice(1)) urls.addObject($.NSURL.fileURLWithPath(p)); return String(pb.writeObjects(urls)); } '
  + 'const urls = pb.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL), $()), out = []; '
  + 'for (let i = 0; i < (urls.isNil() ? 0 : urls.count); i++) { const u = urls.objectAtIndex(i); if (u.isFileURL) out.push(ObjC.unwrap(u.path)); } '
  + 'return JSON.stringify(out); }';
const clip = (...args) => exec("osascript", ["-l", "JavaScript", "-e", CLIP, ...args]);

// The files on the clipboard: { paths } (absolute), or { error }.
export async function clipboardFiles() {
  try {
    const done = await clip("read");
    if (done.code !== 0) return { error: done.stderr.trim() || "The clipboard could not be read" };
    const paths = JSON.parse(done.stdout);
    return { paths: Array.isArray(paths) ? paths.filter((p) => typeof p === "string" && p.startsWith("/")) : [] };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}

// Runs a request. Resolves with { error }, or with what it made: { name } for a copy,
// { trashed } (where it is in the Trash, when `trash` said) for a trash, else {}.
// "add" is run one source at a time, as { op: "add", root, on, to, source }; "paste" and "pick"
// are the panel's to turn into that (main.js).
export async function perform(r) {
  try {
    if (r.op === "open") return await external.open(r.app, r);
    const abs = (path) => under(r.root, path);
    const taken = (path) => ({ error: `“${base(path)}” already exists in ${parent(path) || "the top folder"}` });
    if (r.op === "move") {
      const recase = r.from !== r.to && r.from.toLowerCase() === r.to.toLowerCase() && parent(r.from) === parent(r.to);
      const done = await exec("sh", ["-c", await script("move"), "file-explorer", abs(r.from), abs(r.to), recase ? "case" : "move"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 18) return { error: `“${base(r.from)}” is no longer there` };
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be moved" };
    }
    if (r.op === "copy" || r.op === "add") {
      // A duplicate goes next to the original under a new name; an added file keeps its name.
      const add = r.op === "add", from = add ? r.source : abs(r.from), name = base(from);
      if (add && !canShare(r.on)) return { error: "Only folders on this Mac can take files from it" };
      const { stem, ext, n } = add ? { stem: name, ext: "", n: 0 } : copyName(name, r.dir);
      const into = add ? (r.to ? abs(r.to) : r.root) : parent(from);
      const done = await exec("sh", ["-c", await script("copy"), "file-explorer", from, into, stem, ext, String(n)], { on: r.on, timeout: COPY_TIMEOUT });
      if (done.code === 17) return taken(join(r.to, name));
      if (done.code === 18) return { error: `“${name}” is no longer there` };
      if (done.code === 19) return { error: "No free name could be made for the copy" };
      if (done.code === 20) return { error: "The folder it was going to is no longer there" };
      if (done.code === 22) return { error: "A folder can't be copied into itself" };
      return done.code === 0 ? { name: done.stdout } : { error: done.stderr.trim() || "It could not be copied" };
    }
    if (r.op === "make") {
      const done = await exec("sh", ["-c", await script("make"), "file-explorer", abs(r.to), parent(abs(r.to)), r.dir ? "dir" : "file"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 20) return { error: "The folder it was going to is no longer there" };
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be created" };
    }
    if (r.op === "clip") {
      if (!canShare(r.on)) return { error: "Only files on this Mac can go on its clipboard" };
      const done = await clip("write", abs(r.from));
      return done.code === 0 && done.stdout.trim() === "true" ? {} : { error: done.stderr.trim() || "The clipboard didn't take it" };
    }
    if (r.op === "trash") {
      if (!canTrash(r.on)) return { error: "Only files on this Mac can go to the Trash" };
      // The system's own, by its path: another `trash` on the PATH may not take `-v`, or not as this.
      const done = await exec("/usr/bin/trash", ["-v", abs(r.from)]);
      return done.code === 0 ? { trashed: trashedPath(`${done.stdout}\n${done.stderr}`) } : { error: done.stderr.trim() || "It could not be moved to the Trash" };
    }
    if (r.op === "restore") {
      const done = await exec("sh", ["-c", await script("move"), "file-explorer", r.trashed, abs(r.to), "move"], { on: r.on });
      if (done.code === 17) return taken(r.to);
      if (done.code === 18) return { error: `“${base(r.to)}” is no longer in the Trash` };
      return done.code === 0 ? {} : { error: done.stderr.trim() || "It could not be put back" };
    }
    return { error: `Unknown request “${r.op}”` };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}
