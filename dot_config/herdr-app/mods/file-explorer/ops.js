// What the panel does to files, and how its menu and dialogs ask for it.
//
// A menu or a dialog is a short-lived copy of this mod: it is gone before a program it started
// could answer. So it leaves a request in shared state, and the panel, which stays, takes it,
// runs it and reports what went wrong. A request is one of:
//   { op: "move",    root, on, from, to }   paths under root; a rename is a move in place
//   { op: "copy",    root, on, from, dir }  a duplicate next to the original, named "a copy.txt"
//   { op: "make",    root, on, to, dir }    a new, empty file at `to`, or (dir) a new folder
//   { op: "add",     root, on, to, sources }   copies of files from elsewhere (absolute paths)
//                                              into the folder `to`: a drop from another pane
//   { op: "pick",    root, on, to }         the same, for files the person picks: the panel opens
//                                           the system's file picker when it takes this
//   { op: "open",    app, path, on, dir, repo? }  an external-apps.js choice for an absolute path
// `undo: true` on a request marks the reverse of an earlier one (main.js): it only changes the toast.

import { appHome, exec, focused, panes, readTextFile, run, shared, setShared } from "herdr";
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

// Runs a request. Resolves with { error }, or with what it made: { name } for a copy, else {}.
// "add" is run one source at a time, as { op: "add", root, on, to, source }; "pick" is the
// panel's to turn into that (main.js).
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
    return { error: `Unknown request “${r.op}”` };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}
