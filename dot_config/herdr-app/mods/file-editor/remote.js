// Saving a file on another machine. Herdr's writeTextFile writes on this computer only, so the
// text goes there as arguments of a shell script, run with sh through exec(..., { on }).
// Nothing is installed there: the script travels with every call.
//
// The file is written as a whole or not at all. The new text is put in a folder next to the
// file, and only when it is complete does it take the place of the old one, in one step (a
// rename). The file that was read is kept as a copy, byte for byte, and the file is compared
// with that copy before the rename: if it is no longer what was read, the save is stale and
// nothing is written. That comparison is the whole check -- a checksum is 32 bits and says
// nothing about the bytes.
//
//   1. look: the file is copied into a folder of our own, next to it, and the copy is sent
//      back. The copy is what the new text is compared with, and later with the file as it is.
//   2. The new text goes into another file of that folder, in pieces: one argument can't hold
//      more than about 128 KB on Linux.
//   3. done: the file is copied again and compared with the copy of step 1. If it is the
//      same, the new text is written into that copy and the copy takes the name of the file,
//      in one step, so the file is never half written. If it is not the same, the save is
//      stale (17) and nothing is written.
//   4. drop: everything this save made is removed. It is called when a save fails.
//
// The folder of a save is ours alone (mode 700, a name nobody else can guess), so that a copy
// of a private file is not readable by another account, even for the time the save takes.
//
// A file that is a link to another file is written through the link: the link stays a link and
// the file it points at is the one that is written. The mode and the owner of that file are
// kept; what pointed at it (a hard link) does not follow it to the new file.
//
// Two saves of the same file at the same time: the one that comes second finds the file
// changed and is stale. That holds for saves that follow this protocol, which take a lock on
// the file while they write. Another program writing the file in the very instant of the
// rename is held by nothing, as it is not held by writeTextFile either: the file is compared
// with what was read again, right before the rename, so that only that one instant is open.
//
// The lock is in a folder of our own (mode 700, ours), so that nobody else can put a file
// there: a link in place of the lock is never opened, and never written through. There is no
// save without the lock: if it cannot be taken, the save is not made. The lock is a file that
// flock holds, and the kernel lets it go when the save is cut off. flock is part of
// util-linux and is on every Linux; a machine without it cannot save a file this way, and
// says so. The lock is named after the file itself -- the folder it is in, the way it was
// spelled, put in one shape -- so that two spellings of one file take one lock.
//
// The copy that takes the place of the file keeps what the file had: its mode, its owner and
// its extended attributes (the capabilities of a program, for one). When they
// cannot be kept -- a file of another account, for instance -- the save is not made: a file
// whose permissions changed under the one who saved it is worse than a file that was not saved.
//
// What this protocol promises, and what it does not:
//
//   Promised: the file is written as a whole or not at all -- the text takes its place in one
//   rename, so the file is never half written; a file that is no longer what was read is not
//   written over (the save is stale, and says so); the mode, the owner and the extended
//   attributes of the file are kept, or the save is not made at all; a link stays a link and the file it points at is
//   the one that is written; two saves of this protocol at the same time: one is written and
//   the other is stale; what a save makes is private (a folder of mode 700, with files of
//   mode 600, under a name that cannot be guessed), and nothing of it is left beside the file
//   when the save ends.
//
//   Not promised: this is not a compare-and-swap against every other program. A program that
//   writes the file in the very instant of the rename is held by nothing: the file is
//   compared with what was read again, right before the rename, so that window is one
//   instruction long. The lock binds the saves that follow this protocol, and nothing else.
//   Two names of one file (a hard link) take two locks, and after the write the file is a file
//   of its own: a save through one name is not seen by a save through the other.
//
//   When the machine goes away, or the editor is closed before the save is finished, the save
//   cannot be completed: the file is not written (none of the new text ever reaches it), and
//   what the save made stays on that machine -- its own folder beside the file, private,
//   holding a copy of the file as it was read and the text of the save. It is not in the way
//   of the next save, and nothing else is ever removed by it. Reopening the editor and saving
//   again compares the file with the text that was read then: a file that changed in the
//   meantime makes that save stale, and the editor asks what to do.

import { appHome, exec, readTextFile } from "herdr";

// $1: look | part | done | drop   $2: the file   $3: the id of this save
// $4 (part|done|drop): the folder of this save   $5 (part|done): a piece of text
// $6 (part|done): 1 for the first piece
// 17: the file is not what was expected.

// The shell of the save is a file of its own, remote-save.sh, in the home of the app: it is
// read when it is first needed and kept, so that it can be read, checked and changed as shell,
// and not as a string in this file. The file editor and the project search save a file the
// same way, and there is one script of it, so that the two cannot drift apart.
let saved = null;
export async function script() {
  if (!saved) {
    saved = await readTextFile(appHome() + "/remote-save.sh");
    if (!saved) throw new Error("The script remote-save.sh is not there");
  }
  return saved;
}

// UTF-16 units a piece: at most three bytes each, so under the limit of one argument.
const PIECE = 30000;
const TIMEOUT = 60000;

const run = async (on, ...args) => exec("sh", ["-c", await script(), "sh", ...args], { on, timeout: TIMEOUT });

// The text in pieces, none ending between the two halves of one character.
export function pieces(text) {
  const out = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + PIECE);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(text.slice(at, end));
    at = end;
  }
  return out.length ? out : [""];
}

// What a save found instead of the file it expected.
export class Stale extends Error {
  constructor() { super("The file changed on the other machine while it was being saved"); }
}

// The folder of a save is removed, whatever went wrong: it is a folder of our own, beside the
// file, and it holds everything this save made.
const drop = async (on, path, id, side) => { try { await run(on, "drop", path, id, side); } catch { } };

// Writes the text to the path on the machine, if the file there is still the expected one (its
// text; null: there must be no file). Throws Stale when it is not, an Error when it can't.
export async function write(path, on, text, expected) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const seen = await run(on, "look", path, id);
  if (seen.code !== 0) throw new Error(seen.stderr.trim() || "The file can't be read");
  // The answer is cut into pieces by a byte of its own: the folder the save works in is made
  // for this save alone, its name is one nobody else can guess, and a name may hold a line
  // break -- so it is not sent as a line of text.
  const first = seen.stdout.indexOf("\0");
  const side = first < 0 ? "" : seen.stdout.slice(0, first);
  const rest = first < 0 ? "" : seen.stdout.slice(first + 1);
  const br = rest.indexOf("\0");
  const head = (br < 0 ? rest : rest.slice(0, br)).trim();
  const body = br < 0 ? "" : rest.slice(br + 1);
  // What the save found: the file, or no file. The path of the file that is written is kept
  // by the script itself, in the folder of the save: a name can hold anything, and a line of
  // text cannot.
  const kind = head;
  // The file is not what was expected: it is stale, and nothing of this save is left behind.
  if (kind === "absent" ? expected !== null : expected === null || body !== expected) {
    await drop(on, path, id, side);
    throw new Stale();
  }
  const parts = pieces(text);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    let r;
    try { r = await run(on, last ? "done" : "part", path, id, side, parts[i], i === 0 ? "1" : "0"); }
    catch (e) { await drop(on, path, id, side); throw e; }
    if (r.code === 17) { await drop(on, path, id, side); throw new Stale(); }
    if (r.code !== 0) { await drop(on, path, id, side); throw new Error(r.stderr.trim() || "The file can't be written"); }
  }
}
