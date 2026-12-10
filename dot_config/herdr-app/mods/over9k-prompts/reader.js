// The file of a session: the bytes that are read of it, the place where the
// next read starts, and the identity of the file that is read.
//
// This part knows nothing of the format of Command Code: the records of the
// lines that were read are parsed by the adapter that is given to it.
// commandcode.js is that adapter.
//
// The helper is a small Python program (session.py): it opens the file, it
// checks the identity of it, and it reads the bytes of it with os.pread. It
// says in JSON what it read, and what the lines of it are:
//
//   "whole" - the range ends with a whole line;
//   "tail"  - the range ends with a line that is not whole yet;
//   "none"  - the range holds no whole line at all;
//   "first" - the range starts in the middle of a line.
//
// The reader does not have to guess any of that from a number of bytes: the
// state of the lines is said, and the offset of the next read is said with it.

// How long a command that reads a file may take.
const TIMEOUT = 5000;

// How many records of a transcript are kept. The Timeline shows the last
// turns of a session, and the session of a long day is not kept in memory
// whole: the oldest records are let go when there are too many of them.
// The history is cut at the beginning of a turn, so that the first turn that
// is shown keeps its question, and the chain of the records of it is whole.
export const MAX_RECORDS = 4000;

// How big a record of a transcript may be. The bound of a read and the
// bound of a record are two things: a record that is bigger than the bound
// of a read is read as one line, and not as a range of bytes. A record that
// is bigger than this is not read, and the panel says what the bound is.
export const MAX_RECORD = 16 << 20;

// A file that is read as it grows: the new bytes are given to it, and it
// keeps the lines that were read. A line that is not whole yet (the file is
// being written) waits for the rest of it; a line that is whole is kept, and
// does not hold back the lines after it.
export function reader() {
  let rest = "";
  const lines = [];
  const feed = chunk => {
    let text = chunk ?? "";
    if (rest) {
      // The line before was whole after all: it ended with the newline this
      // text starts with.
      if (text.startsWith("\n")) lines.push(rest);
      else text = rest + text;
      rest = "";
    }
    const parts = text.split("\n");
    rest = parts.pop() ?? "";
    for (const line of parts) lines.push(line);
    return lines;
  };
  return {
    feed,
    // The end of the file: what is left of the last line is whole now.
    flush() {
      if (rest) lines.push(rest);
      rest = "";
      return lines;
    },
    get lines() {
      return lines;
    },
  };
}

// The files of the sessions of Command Code, newest first. Every file is
// there with its identity - the device and the inode of it - and with its
// first line, when it was read.
//
// One call is one walk of the tree: the helper looks at the candidates
// until the sessions that are wanted are found, and the panel is told
// whether the list is whole. A list that is not whole is said, and not
// shown as one.
//
// The files that are named after the place are read all the same: the
// session that is open is not among the newest ones, and it is read all the
// same.
//
// A scan that failed is an error and not an empty list: the caller says what
// went wrong, and keeps the list it had.
export async function scan(run, helper, root, wanted, limit, marker, extra = []) {
  const args = [
    helper,
    "scan",
    root,
    String(wanted),
    String(limit),
    marker,
    ...extra,
  ];
  const out = await run("python3", args, { timeout: TIMEOUT });
  if (out?.code !== 0) throw new Error(out?.stderr?.trim() || "The sessions of Command Code could not be read");
  let parsed;
  try {
    parsed = JSON.parse(out.stdout ?? "");
  } catch {
    throw new Error("The sessions of Command Code could not be read");
  }
  // An answer that is not the answer of the helper is not an empty list of
  // sessions: it is a mistake, and it is said as one.
  if (!parsed || !Array.isArray(parsed.files)) throw new Error("The sessions of Command Code could not be read");
  return {
    files: parsed.files,
    sessions: Number(parsed.sessions) || 0,
    // The list is not whole when the bound of the candidates was reached
    // before the sessions that were wanted were found.
    truncated: Boolean(parsed.truncated ?? parsed.more),
    // The walk of the tree did not finish: a directory that was not visited
    // may hold a newer session, and the list of the sessions is not whole.
    incomplete: Boolean(parsed.incomplete),
    // The candidates whose header could not be read: what they are, is not
    // known, and the list of the sessions is not whole because of them.
    unreadable: Number(parsed.unreadable) || 0,
    // The candidates that hold no whole line yet: what they are, is not
    // known either, and the list of the sessions is not whole because of
    // them.
    unknown: Number(parsed.unknown) || 0,
    // What the walk cost: how many directories were visited and how many
    // files of them looked like a candidate. It is said, so that the cost
    // of the scan is measured and not guessed at.
    walked: Number(parsed.walked) || 0,
    candidates: Number(parsed.candidates) || 0,
    // How many of the directories were listed again, and how many of them
    // were taken from the cache of the tree: the tree of the sessions is
    // not walked again from the beginning at every poll.
    listed: Number(parsed.listed) || 0,
    reused: Number(parsed.reused) || 0,
    // How many files of the tree were looked at in this scan: the cost of
    // the scan is said, so that it is measured and not guessed at.
    checked: Number(parsed.checked) || 0,
    // How many entries of the directories of the tree were looked at: every
    // entry of a directory is looked at, and the number of them is bounded.
    entries: Number(parsed.entries) || 0,
  };
}

// The first line of one file: the header of a session.
//
// What went wrong is said, and the kind of it is said with it: a file that
// is not there ("missing"), a file that may not be read ("denied"), a file
// that was replaced by another one ("replaced"), and anything else.
//
// The file is opened through the root of the tree of the sessions: a link
// in the way of it is not followed, and the file that is behind such a link
// is not read.
export async function head(run, helper, root, path, identity = "") {
  const out = await run("python3", [helper, "head", root, path, identity], { timeout: TIMEOUT });
  if (out?.code === 2) return { replaced: true };
  if (out?.code !== 0) {
    return { error: out?.stderr?.trim() || "The header of the file could not be read.", kind: kindOf(out) };
  }
  let parsed;
  try {
    parsed = JSON.parse(out.stdout ?? "");
  } catch {
    return { error: "The header of the file could not be read.", kind: "other" };
  }
  return {
    head: parsed?.head ?? null,
    headState: parsed?.headState ?? null,
    headError: parsed?.headError ?? null,
    error: parsed?.error ?? null,
    kind: parsed?.kind ?? null,
    dev: parsed?.dev ?? null,
    ino: parsed?.ino ?? null,
    size: parsed?.size ?? null,
    mtime: parsed?.mtime ?? null,
  };
}

// The bytes of a file from a place on: the text of the whole lines of it, and
// the place where the last whole line ends.
//
// { replaced: true } when another file is at the place of the one that was
// chosen: the identity of the file is checked in the same operation that
// reads it, and the bytes of another file are never taken for the bytes of
// this one. { short: true } when the file is shorter than the place of the
// read: it was written from its beginning, and it is read again.
//
// The file is opened through the root of the tree of the sessions: a link
// in the way of it is not followed, and the file that is behind such a link
// is not read.
export async function read(run, helper, root, path, from, identity, mode = "") {
  const out = await run("python3", [helper, "tail", root, path, String(from), identity, mode], { timeout: TIMEOUT });
  if (out?.code === 2) return { replaced: true };
  if (out?.code === 3) {
    // The file is shorter than the place of the read: it was written from its
    // beginning, and it is read again. Its size is said with it.
    let parsed = null;
    try {
      parsed = JSON.parse(out.stdout ?? "");
    } catch {
      parsed = null;
    }
    return { short: true, size: Number(parsed?.size) || 0 };
  }
  if (out?.code !== 0) {
    let parsed = null;
    try {
      parsed = JSON.parse(out.stdout ?? "");
    } catch {
      parsed = null;
    }
    return {
      error: parsed?.error ?? out?.stderr?.trim() ?? "The file could not be read.",
      kind: parsed?.kind ?? kindOf(out),
    };
  }
  try {
    return JSON.parse(out.stdout ?? "");
  } catch {
    return { error: "The file could not be read.", kind: "other" };
  }
}

// The kind of a command that did not do what it was asked to do.
const kindOf = out => (out?.code === 124 ? "timeout" : "other");

// The transcript of one session, read as the file grows: where the next read
// starts, and what is kept of what was read.
//
// The state of the reader is one thing:
//
//   offset    the place where the next read starts, in bytes;
//   identity  the device and the inode of the file that was read;
//   size      the size of the file that was read;
//   records   the records that the adapter made of the lines that were read;
//   window    how much of the end of the file the first read takes.
//
// The first read of a long file starts at its end: the turns that are wanted
// are the last ones, and the whole file is not read to show them.
//
// `parse` is the adapter of the format: it takes the lines that were read
// and gives back the records. The file itself does not know what a record
// is. `startsTurn` says whether a record begins a turn: the history of a
// long session is cut at such a record, and the turn that is shown first
// keeps its question.
export function transcript(firstBytes = 512000, parse = () => [], startsTurn = null, max = MAX_RECORDS) {
  let offset = 0;
  let recs = [];
  // How much of the file is read the first time. It grows when the last
  // record of the file is bigger than the window.
  let span = firstBytes;
  // Which file was read: the device and the inode of it. A file that is
  // another file is not the file that was read, whatever its size says.
  let fileId = null;
  // The size of the file that was read.
  let size = 0;
  // The beginning of the history was let go: what is kept is the tail of a
  // long session, and the panel says so.
  let cutHistory = false;
  // The oldest records are let go when there are too many of them. The cut is
  // made at the beginning of a turn, and the chain of the records of the
  // turn that is left is whole.
  const trim = () => {
    if (recs.length <= max) return;
    const floor = recs.length - max;
    // The first turn that begins after the limit: the history is cut at the
    // beginning of it, and the turn that is shown first keeps its question.
    let at = floor;
    if (startsTurn) {
      for (let i = floor; i < recs.length; i++) {
        if (startsTurn(recs[i])) {
          at = i;
          break;
        }
      }
    }
    if (at === floor && startsTurn) {
      // No turn begins after the limit: the turn that is here is longer than
      // the limit. Its question is kept, and the records that came before it
      // are let go: the turn is said to be cut, and not shown as a whole one.
      for (let j = recs.length - 1; j >= 0; j--) {
        if (startsTurn(recs[j])) {
          at = j;
          break;
        }
      }
    }
    recs = recs.slice(at);
    cutHistory = true;
  };
  return {
    get offset() {
      return offset;
    },
    get records() {
      return recs;
    },
    get window() {
      return span;
    },
    get identity() {
      return fileId;
    },
    // The state of the reader, for the panel that shows it.
    snapshot() {
      return { offset, size, identity: fileId, window: span, records: recs.length, truncated: cutHistory };
    },
    reset() {
      offset = 0;
      recs = [];
      span = firstBytes;
      fileId = null;
      size = 0;
      cutHistory = false;
    },
    // Where the next read of a file of this size starts. A file that is
    // shorter than what was read of it was replaced: it is read again. A file
    // that is another file was replaced too, and its size says nothing about
    // that: the identity of the file says it.
    plan(metadata = {}) {
      const want = Number(metadata.size) || 0;
      const id = metadata.identity ?? null;
      if (fileId !== null && id !== null && id !== fileId) {
        // Another file is at the place of the one that was read: it is read
        // again, from the end of its own window. The identity of the file is
        // kept until the reset is applied: a read that does not happen must
        // not make the next read forget that the file is another one.
        return { from: Math.max(0, want - span), reset: true, id, size: want };
      }
      if (fileId === null) fileId = id;
      if (offset && want < offset) {
        // The file is a new file: it is read again from the start of its
        // window, and that window starts wherever it starts.
        return { from: Math.max(0, want - span), reset: true, size: want };
      }
      if (offset) return { from: offset, reset: false, size: want };
      return { from: Math.max(0, want - span), reset: false, size: want };
    },
    // The bytes that were read are part of the transcript now. `result` is
    // what the helper said about them: the text of the whole lines, the place
    // where the last whole line ends, and the state of the lines.
    //
    // The reader says what it made of them: whether the range held a whole
    // line, whether the last line of it is not whole yet, and whether the
    // last record of the file was cut off by the window - a range that holds
    // no whole line and starts in the middle of one is a record that is
    // bigger than the window, and the window has to grow.
    accept(plan, result) {
      const state = result?.state ?? "none";
      if (plan.reset) recs = [];
      // The identity of the file is the one that was read: it is kept when
      // the read happened, and not before it.
      if (plan.id !== undefined && plan.id !== null) fileId = plan.id;
      if (Number.isFinite(plan.size)) size = plan.size;
      if (state === "none") {
        // The range holds no whole line: the place of the next read does not
        // move, and the same place is read again. A line that is not whole
        // yet is read again from its beginning when it is whole.
        offset = plan.from;
        return {
          // The range holds no whole line. The line it starts in the middle
          // of is a record that is bigger than the window: the window has to
          // grow, and the file has to be read again from a wider place. A
          // range that starts at the beginning of a line is the last line of
          // the file that is not whole yet: it is read again when it is
          // whole, and the window is not at fault.
          truncated: Boolean(result?.first),
          // There is more of the file to read: the read was cut short by the
          // bound of it, and the rest of it is read next.
          hasMore: Boolean(result?.more),
          hasCompleteLine: false,
          hasIncompleteTail: true,
        };
      }
      // The text of the helper ends with a newline: the last part of it is
      // empty, and the lines that are left are whole.
      const lines = (result?.text ?? "").split("\n");
      lines.pop();
      recs = recs.concat(parse(lines));
      trim();
      // The next read starts after the last whole line.
      offset = Number.isFinite(result?.end) ? result.end : offset;
      return {
        truncated: false,
        hasMore: Boolean(result?.more),
        hasCompleteLine: true,
        hasIncompleteTail: state === "tail",
      };
    },
    // The last record of the file is bigger than the window: the window is
    // doubled, and the file is read again from a wider place.
    grow(size) {
      if (span >= size) return null;
      // The window does not grow beyond the bound of a record: a record that
      // is bigger than that is not read, and the panel says what the bound
      // is.
      if (span >= MAX_RECORD) return null;
      span = Math.min(size, span * 2, MAX_RECORD);
      const from = Math.max(0, size - span);
      // The file is read again from the wider place, and the records are read
      // again with it: the place where the read stopped is the wider one,
      // and the poll that follows goes on from there.
      offset = from;
      recs = [];
      return { from, reset: true, size };
    },
  };
}

// Does the session that is open have to be closed? The focus is on another
// project: the conversation of one agent is not shown in the place of
// another's.
export function closes(openCwd, focusCwd) {
  // The focus is not known: there is no other project to show.
  if (!focusCwd) return false;
  // The project of the session that is open is not known: the session is
  // closed, and it is not shown in the place of a project it may not belong
  // to.
  if (!openCwd) return true;
  return openCwd !== focusCwd;
}

// May the conversation of the session be shown under the focus? The project
// of the session is not known and the focus is on a project: the session may
// be of another one, and it is not shown in the place of a project it may not
// belong to. A session whose project is known is shown: the person chose it
// out of the list, and the list says which project it is of.
export function shows(openCwd, focusCwd) {
  // The focus is not known: there is no other project to show.
  if (!focusCwd) return true;
  // The project of the session is not known: it may be of another project.
  return Boolean(openCwd);
}
