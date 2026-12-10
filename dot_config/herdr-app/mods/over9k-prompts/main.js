// The Timeline of the panel: the turns of a Command Code session, one after
// the other, with what the answer says of itself.
//
// The presentation is Over9k's (herunan/herdr-over9k, MIT): a panel of the
// timeline. What it shows is not Over9k's either: Over9k reads Claude Code
// sessions, this setup reads the sessions of Command Code, and only those.
//
// Command Code writes the answer of a turn when the turn is done, so a turn
// that is still running has no answer and no numbers. The panel says that,
// and says nothing else about it: there is no live counter to read.
// docs/provider-contracts.md says what the format is and what is not there.
//
// Which session is shown is the person's choice. Herdr knows no session id of
// a provider, so the session of the focused agent cannot be found by looking
// for it: the sessions are listed, and the one that is wanted is opened. When
// the focus moves to another project, what is open is closed, so that the
// conversation of one agent is not shown in the place of another's.
//
// The mod has three parts. reader.js reads the files: the bytes of them, the
// place of the next read, and the identity of the file. session.py is the
// helper that touches the filesystem: it opens the file, checks its identity,
// and reads the bytes of it. commandcode.js knows the format of Command Code:
// the records, the tree of them, and the turns. This file is the panel: what is
// on the screen, and when it is looked at.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, checking, exec, focused, home, theme, window } from "herdr";
import { closes, head, read, scan, shows, transcript } from "./reader.js";
import { adapter, project } from "./commandcode.js";

// How often the sessions are looked at.
const POLL_MS = 5000;

// How many sessions are listed. The newest ones are the ones that are wanted.
const MAX_SESSIONS = 25;

// How many files of the projects directory are looked at in one scan. The
// headers of the files are read until the sessions that are wanted are
// found: a file of the projects directory that is not a session does not
// count as one, and it does not stop the walk. This is the bound of the
// candidates that are looked at, and a bound that is reached says that the
// list is not whole.
const SCAN_LIMIT = 2000;

// How many pieces of a file are read in one poll. A file that grew a lot is
// read in pieces, and the rest of it is read by the polls that follow.
const MAX_CHUNKS = 4;

// How much of a session is read the first time it is opened. A long
// transcript is read from its end: the turns that are wanted are the last
// ones, and the whole file is not read to show them.
const FIRST_BYTES = 512000;

const ROOT = () => `${home()}/.commandcode/projects`;

// The helper that reads the files: a small Python program that knows the
// filesystem and nothing of the format of a session.
const HELPER = () => `${appHome()}/mods/over9k-prompts/session.py`;

export default class Timeline extends View {
  init(_props, cx) {
    // The window of the first read of a transcript. A record that is bigger
    // than it is read again with a wider one.
    this.firstBytes = FIRST_BYTES;
    // The sessions that were found: the newest ones.
    this.sessions = [];
    // The session that is open. It is one thing, and it is the whole of what
    // is known about it: where it was started, what was read of it, what is
    // on the screen, and whether that is what the file says now.
    this.openSession = null;
    // The number of the opening that counts. The result of an opening that
    // is not the one that is wanted any more is thrown away.
    this.generation = 0;
    // One operation at a time.
    this.queue = Promise.resolve();
    // A poll that is running is not joined by another one: the next tick
    // reads what was written in the meantime.
    this.polling = false;
    // What went wrong when the sessions were looked for. The list that was
    // there is kept.
    this.scanError = null;
    // The list of the sessions is not whole: the directory holds more files
    // than were looked at, and the panel says so.
    this.listIncomplete = false;
    // Some of the files of the projects directory could not be read: what
    // they are, is not known, and the list of the sessions is not whole
    // because of them.
    this.listUnreadable = 0;
    // Some of the files of the projects directory do not say yet what they
    // are: they hold no whole line yet, and the list of the sessions is not
    // whole because of them.
    this.listUnknown = 0;
    this.focusCwd = null;
    // What the panel says about a session that it does not show.
    this.notice = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          // A window that is not presented is not looked at: the files are
          // not scanned until it comes back.
          if (window()?.visible !== false) await this.poll(cx);
        } catch (e) {
          this.scanError = e?.message ?? String(e);
          // The panel says what went wrong.
          cx.notify();
        }
        await cx.sleep(POLL_MS);
      }
    });
  }

  // The session that is open, and the parts of it that the panel shows.
  get selected() {
    return this.openSession?.path ?? null;
  }
  get openCwd() {
    return this.openSession?.cwd ?? null;
  }
  get turns() {
    return this.openSession?.turns ?? [];
  }
  get unavailable() {
    return this.openSession?.status === "unavailable";
  }
  get stale() {
    return this.openSession?.status === "stale";
  }

  async poll(cx) {
    // A poll that is running is not joined by another one.
    if (this.polling) return;
    this.polling = true;
    try {
      this.checkFocus();
      await this.refresh();
      // The focus may have moved while the sessions were scanned: the session
      // of the agent that was here is not shown to the agent that is here now.
      this.checkFocus();
      if (this.openSession) await this.read();
      // And it may have moved while the transcript was read: the turns of the
      // session that was here are not shown to the agent that is here now.
      this.checkFocus();
      cx.notify();
    } finally {
      this.polling = false;
    }
  }

  // The sessions of Command Code are looked for again, and what went wrong
  // is said. A scan that failed keeps the list that was there.
  async refresh() {
    try {
      this.sessions = await this.list();
      this.scanError = null;
    } catch (e) {
      // A scan that failed is not an empty list: the list that was there is
      // kept, and the panel says what went wrong.
      this.scanError = e?.message ?? String(e);
    }
  }

  // The focus of the window, and what it means for what is open. The focus
  // is looked at again after every step that waits: the focus can move while
  // the sessions are scanned or a transcript is read.
  checkFocus() {
    const cwd = focused()?.cwd ?? null;
    if (cwd === this.focusCwd) return;
    this.focusCwd = cwd;
    // What the panel said about a session is said of that project: the focus
    // is elsewhere now, and the reason is not the one of this focus.
    this.notice = null;
    // The focus is somewhere else: the session of the agent that was here is
    // not shown to the agent that is here now.
    if (this.openSession && closes(this.openSession.cwd, cwd)) this.close();
  }

  // One operation at a time. The transcript of the session that is open is
  // read by one operation, and the next one waits for it: two reads of one
  // file at the same time would read the same bytes twice. The queue is the
  // only thing that serializes the work; what was read by an operation that
  // is not wanted any more is thrown away by its number.
  run(op) {
    const next = this.queue.then(op, op);
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  // The sessions of Command Code, newest first. Their header says where they
  // were started, which is what the list shows.
  //
  // The tree is walked once, and the headers of the files are read until the
  // sessions that are wanted are found: a file of the projects directory that
  // is not a session does not count as one, and it does not stop the walk.
  //
  // The session that is open is named after the place: it may be older than
  // all the sessions that are listed, and it is read all the same.
  //
  // A list that is not whole is said, and not shown as a whole one.
  async list() {
    const found = [];
    const seen = new Set();
    const extra = this.openSession ? [this.openSession.path] : [];
    const res = await scan(exec, HELPER(), ROOT(), MAX_SESSIONS, SCAN_LIMIT, adapter.sessionMarker, extra);
    for (const f of res.files) {
      // What is known of the session that is open is said here: its file is
      // read as well, and the panel knows whether it is there.
      if (this.openSession && f.path === this.openSession.path) this.applyFile(f);
      const s = this.sessionOf(f);
      if (!s || seen.has(s.path)) continue;
      seen.add(s.path);
      found.push(s);
    }
    // The list holds the newest sessions that were found, and not a bound of
    // the files that were looked at.
    // The bound of the files that were looked at is said, when it was
    // reached: a list that is not whole is not shown as a whole one.
    this.listIncomplete = (res.truncated && found.length < MAX_SESSIONS) || res.incomplete || res.unknown > 0;
    // Some of the files of the projects directory could not be read: what
    // they are, is not known, and the list of the sessions is not whole
    // because of them.
    this.listUnreadable = res.unreadable ?? 0;
    // The files that do not say yet what they are: a file that holds no
    // whole line is not a file that is not a session.
    this.listUnknown = res.unknown ?? 0;
    return found.slice(0, MAX_SESSIONS);
  }

  // What is known of one file of the projects directory: it is a session
  // when its own first record says so, and it is not one otherwise.
  sessionOf(f) {
    // A header that could not be read is not a header that says the file is
    // not a session: what the file is, is not known, and it is not listed.
    if (f.headState !== "ok") return null;
    const recs = adapter.parseRecords([f.head]);
    if (!adapter.isSession(recs)) return null;
    const s = adapter.getSessionMetadata(recs);
    // A header that says nothing about the session is not a session of the
    // list: what it is, is not known, and it cannot be chosen.
    if (s.id == null && s.cwd == null) return null;
    // The device and the inode of the file say which file it is: a file that
    // was replaced is another file, and its size says nothing about that. The
    // id of the session is another thing, and it is kept apart.
    return {
      path: f.path,
      file: `${f.dev}:${f.ino}`,
      mtime: Number(f.mtime) || 0,
      size: Number(f.size) || 0,
      id: s.id,
      cwd: s.cwd,
      startedAt: s.startedAt,
      name: project(s.cwd),
    };
  }

  // What the scan says about the file of the session that is open: it is
  // there, it is not there, or it could not be read.
  applyFile(f) {
    const open = this.openSession;
    if (!open) return;
    if (f.kind === "missing") {
      // The session is not there any more: it was deleted, and the turns of a
      // file that is not there are not shown as the turns of a session.
      open.status = "unavailable";
      open.turns = [];
      open.transcript?.reset();
      open.fileIdentity = null;
      open.size = 0;
      return;
    }
    if (f.error) {
      // The file could not be read: what is on the screen is from the last
      // read, and the panel says so.
      open.status = open.turns.length ? "stale" : "error";
      open.error = f.error;
      return;
    }
    // The file is there. Its identity is not taken over here: a file that was
    // replaced is not the session that was open, and the header of it is read
    // again before any of it is shown.
    const fileIdentity = `${f.dev}:${f.ino}`;
    if (open.fileIdentity && open.fileIdentity === fileIdentity) {
      // It is the same file: its size is what it is now, and the read that
      // follows reads what was written since the last one.
      open.size = Number(f.size) || 0;
    } else if (open.fileIdentity) {
      // Another file is at the place of the session: it is checked before
      // anything of it is shown.
      open.pendingIdentity = fileIdentity;
    }
  }

  // The sessions that the list shows: the newest ones.
  shown() {
    return this.sessions.slice(0, MAX_SESSIONS);
  }

  // The turns of the session that is open. Only what was written since the
  // last read is read and parsed; a file that got shorter was replaced, and
  // is read from the beginning again.
  async read() {
    const open = this.openSession;
    if (!open) {
      this.close();
      return;
    }
    const gen = this.generation;
    await this.run(() => this.readNow(open.path, gen));
  }

  // A record that is bigger than the bound of a read is read as one line,
  // with the bound of a record: the helper looks for the beginning of the
  // line and reads it whole. A record that is bigger than the bound of a
  // record is not read, and the answer of the helper says what the bound is.
  async readLine(path, plan, identity) {
    return await read(exec, HELPER(), ROOT(), path, plan.from, identity, "line");
  }

  // The read of the session that is open. It runs inside the queue, so that
  // no other read of the same file is running beside it, and the result of
  // it is thrown away when the session that was read is not the one that is
  // open any more.
  async readNow(path, gen) {
    const open = this.openSession;
    if (!open || open.path !== path || gen !== this.generation) return;
    if (open.status === "unavailable") return;
    // A session whose file was replaced by another one is not read again:
    // what it holds now is another conversation, and it is not shown in the
    // place of this one.
    if (open.status === "replaced") return;
    // A session whose header could not be read has no reader of its own: it
    // is not read again here.
    if (!open.transcript) return;
    // The file of the session was replaced: it is checked before anything of
    // it is shown.
    if (open.pendingIdentity && open.pendingIdentity !== open.fileIdentity) {
      const same = await this.verifyFile(open, gen);
      if (!same) return;
    }
    let identity = open.fileIdentity ?? null;
    let size = open.size ?? 0;
    let plan = open.transcript.plan({ size, identity });
    // Nothing was written since the last read. A file that was replaced by an
    // empty one is read again from the beginning: what was read of the old
    // one is gone, and the panel says that there is nothing.
    if (!plan.reset && plan.from >= size) {
      // Nothing is left to read: the transcript is whole, and it is said so.
      if (open.status === "partial") {
        open.status = "ready";
        open.error = null;
      }
      return;
    }
    // The file was not read whole: the bound of the work of one poll was
    // reached and there is more of the file to read. What is on the screen
    // is a part of the transcript, and the panel says so.
    let partial = false;
    // How many reads of the file were made in this poll. The first read is a
    // read too: the budget of the poll is the number of the reads, and not
    // the number of the reads after the first one.
    let chunks = 0;
    for (let tries = 0; ; tries++) {
      const got = await read(exec, HELPER(), ROOT(), path, plan.from, identity);
      if (!got || got.error) {
        if (got?.kind === "missing") {
          // The file of the session is not there any more: it is gone, and
          // what was read of it is not shown in its place.  It is not shown
          // as the last read either: there is no last read of a file that
          // is not there.
          open.status = "unavailable";
          open.turns = [];
          open.transcript?.reset();
          open.fileIdentity = null;
          open.size = 0;
          open.error = null;
          return;
        }
        // A file that could not be read: the panel says what went wrong, and
        // keeps what it has. What is on the screen is from the last read.
        open.status = open.turns.length ? "stale" : "error";
        open.error = got?.error ?? `The transcript of ${path} could not be read.`;
        return;
      }
      if (got.replaced) {
        // Another file is at the place of the session that was chosen: its
        // bytes are not read at all. The header of it is read before any of
        // it is shown: the file may hold the same session - a file that was
        // written and replaced - or another one, and another one is not
        // shown in the place of this one.
        open.transcript.reset();
        open.turns = [];
        open.error = null;
        open.status = "loading";
        if (tries >= 2) return;
        const same = await this.verifyFile(open, gen);
        if (!same) return;
        identity = open.fileIdentity ?? null;
        size = open.size ?? 0;
        plan = open.transcript.plan({ size, identity });
        continue;
      }
      if (got.short) {
        // The file is shorter than the place of the read: it was written from
        // its beginning, and it is read again.
        open.transcript.reset();
        open.turns = [];
        if (tries >= 2) return;
        size = Number(got.size) || 0;
        open.size = size;
        plan = open.transcript.plan({ size, identity });
        continue;
      }
      // The session that is open is still this one: another one was opened
      // while the file was read.
      if (gen !== this.generation || this.openSession !== open) return;
      let res = open.transcript.accept(plan, got);
      chunks += 1;
      if (got.state === "none" && !got.first) {
        // A record of the transcript is bigger than the read that is bounded:
        // it is read as one line, with the bound of a record. The two bounds
        // are two things, and a record that is bigger than the bound of a
        // read is not bigger than the bound of a record.
        const line = await this.readLine(path, plan, identity);
        chunks += 1;
        if (!line || line.error) {
          // The record could not be read: the panel says what went wrong,
          // and keeps what it has.
          open.status = open.turns.length ? "stale" : "error";
          open.error = line?.error ?? `A record of the transcript of ${path} could not be read.`;
          return;
        }
        if (line.state === "none") {
          // The record is not whole yet: the file ends in the middle of it,
          // and it is read again when it is whole.
          break;
        }
        res = open.transcript.accept(plan, line);
      }
      // The last record of the file is bigger than the window: the window is
      // doubled, and the file is read again from a wider place. The turns
      // that were found are not what says this: a session of service records
      // alone has no turn, and the file is not read whole for it.
      if (res.truncated) {
        const wider = open.transcript.grow(size);
        if (!wider) {
          // The window cannot grow any more: the record is read as one line,
          // with the bound of a record. A record that is bigger than that is
          // not read, and the panel says what the bound is.
          const line = await this.readLine(path, plan, identity);
          chunks += 1;
          if (!line || line.error) {
            open.status = open.turns.length ? "stale" : "error";
            open.error = line?.error ?? `A record of the transcript of ${path} could not be read.`;
            return;
          }
          if (line.state === "none") {
            // The record is not whole yet: the file ends in the middle of it,
            // and it is read again when it is whole.
            break;
          }
          res = open.transcript.accept(plan, line);
        } else {
          plan = wider;
          // The window is wider now: the file is read again from the wider
          // place. The window does not grow beyond the bound of a record,
          // and the reads of it are few: the window is doubled every time.
          continue;
        }
      }
      // There is more of the file to read: it grew a lot between two polls,
      // and it is read in pieces. The work of one poll is bounded.
      if (res.hasMore && chunks < MAX_CHUNKS) {
        plan = open.transcript.plan({ size, identity });
        continue;
      }
      if (res.hasMore) {
        // The bound of the work of one poll is reached and there is more of
        // the file to read: the rest of it is read by the polls that
        // follow, and what is on the screen is not the whole of it yet.
        partial = true;
      }
      break;
    }
    open.turns = adapter.buildTurns(open.transcript.records);
    open.status = partial ? "partial" : "ready";
    open.error = null;
  }

  close() {
    // An opening that is waiting for a header is not the one that counts.
    this.generation += 1;
    this.openSession = null;
  }

  // Is the session of a file the session that is open? The id of the session
  // says it, and the project says it: a file that holds another session is
  // not the session that was open, and it is not shown in its place.
  sameSession(open, meta) {
    const id = meta?.id ?? null;
    const cwd = meta?.cwd ?? null;
    // The identity of a session is its id and its project, and both of them
    // are needed to say that a file holds the session that is open.  A
    // header that holds one of them is not enough: a file that was replaced
    // may hold another session, and one field that is the same does not say
    // that it is the same conversation.
    if (open.sessionId == null || id == null) return false;
    if (open.cwd == null || cwd == null) return false;
    if (id !== open.sessionId) return false;
    return cwd === open.cwd;
  }

  // Is the session of a file the session that a row of the list named? The
  // id of the session says it, and the project says it. A row of the list
  // that names a session that is not there any more is a row that is out of
  // date, and the session that is at the place of it is not opened in the
  // place of the one that was chosen.
  sameEntry(known, meta) {
    // Nothing is known of the row: there is nothing to compare, and the
    // file is opened by what its own header says.
    if (!known) return true;
    const id = known.id ?? null;
    const cwd = known.cwd ?? null;
    // The row names nothing: there is nothing to compare, and the file is
    // opened by what its own header says.
    if (id == null && cwd == null) return true;
    // The identity of a session is its id and its project, and both of them
    // are compared.  A row that does not name an id cannot say that the file
    // that is there now holds the session that was chosen: the file was
    // replaced, and one field that is the same does not say that it is the
    // same conversation.
    if (id !== (meta?.id ?? null)) return false;
    if (cwd !== (meta?.cwd ?? null)) return false;
    return true;
  }

  // The row of the list is out of date: the file at that place holds another
  // session now. The session that was chosen is not opened in the place of
  // the one that is there, the panel says why, and the list is looked at
  // again.
  async staleEntry(cx) {
    this.notice = "The entry of the list is out of date: the file at that place holds another session now. The list has been looked at again.";
    await this.refresh();
    cx.notify();
  }

  // The file of the session was replaced. The header of the file that is
  // there now is read: it may hold the same session - a file that was written
  // and replaced - or another one, and another one is not shown in the place
  // of this one.
  //
  // The answer is whether the session is still the one that is open. The
  // conversation that was open is not kept when it is not: what the file
  // holds now is another conversation, and it is said.
  async verifyFile(open, gen) {
    const fresh = await head(exec, HELPER(), ROOT(), open.path, "");
    if (gen !== this.generation || this.openSession !== open) return false;
    open.pendingIdentity = null;
    if (fresh.error) {
      // The file that is there now could not be read: it is not the session
      // that was open, and it is not shown.
      open.status = "error";
      open.error = fresh.error;
      open.turns = [];
      open.transcript?.reset();
      return false;
    }
    const recs = adapter.parseRecords(fresh.head ? [fresh.head] : []);
    const meta = adapter.getSessionMetadata(recs);
    const same = fresh.headState === "ok" && adapter.isSession(recs) && this.sameSession(open, meta);
    if (!same) {
      // The file holds another session, or it holds nothing that says what it
      // is: the conversation that was open is not shown, and the panel says
      // why.
      open.status = "replaced";
      open.error = "The file of this session holds another session now: the conversation that was open is not shown.";
      open.turns = [];
      open.transcript?.reset();
      open.fileIdentity = null;
      return false;
    }
    // It is the same session, in a file that was written and replaced: the
    // reader begins again with the file that is there now.
    open.fileIdentity = fresh.dev != null ? `${fresh.dev}:${fresh.ino}` : null;
    open.size = Number(fresh.size) || 0;
    open.transcript?.reset();
    open.turns = [];
    open.error = null;
    open.status = "loading";
    return true;
  }

  async open(path, cx) {
    // The number of this opening: an opening that waits for a header and
    // finds that a newer one has come in the meantime wins nothing.
    const gen = ++this.generation;
    // The focus as it is now: the session that is opened is opened under it.
    const focus = focused()?.cwd ?? null;
    // The project of the session that is open is said here, and not in the
    // list of the sessions, which holds the newest ones only. The list knows
    // the project of the sessions that it shows; the header of a session that
    // it does not show is read here, so that the session that is open knows
    // its project too.
    const known = this.sessions.find(s => s.path === path) ?? null;
    // The header of the file is read of the file that is open: the identity
    // of it is checked in the same operation that reads it.
    const head_ = await head(exec, HELPER(), ROOT(), path, known?.file ?? "");
    if (gen !== this.generation) return;
    if (head_.replaced) {
      // Another file is at the place of the session: its header is read again,
      // and the file that is there now is the one that is opened.
      const again = await head(exec, HELPER(), ROOT(), path, "");
      if (gen !== this.generation) return;
      Object.assign(head_, again);
    }
    if (head_.error) {
      // What went wrong is said, and it is not taken for a session whose
      // project is not known: the file is not there, or it may not be read.
      this.openSession = {
        path,
        sessionId: null,
        fileIdentity: null,
        pendingIdentity: null,
        cwd: null,
        size: 0,
        transcript: null,
        turns: [],
        status: head_.kind === "missing" ? "unavailable" : "error",
        error: head_.error,
      };
      cx.notify();
      return;
    }
    if (head_.headState !== "ok") {
      // The header was not read: what the file is, is not known, and a file
      // that says nothing is not opened as a session.
      this.openSession = {
        path,
        sessionId: null,
        fileIdentity: null,
        cwd: null,
        size: 0,
        transcript: null,
        turns: [],
        status: "error",
        error: head_.headError ?? "The header of this session could not be read.",
      };
      cx.notify();
      return;
    }
    const recs = adapter.parseRecords(head_.head ? [head_.head] : []);
    const meta = adapter.getSessionMetadata(recs);
    if (!adapter.isSession(recs)) {
      if (known) {
        // The row of the list is out of date: the file at that place holds
        // something else now. It is not opened in the place of the session
        // that was chosen, and the list is looked at again.
        await this.staleEntry(cx);
        return;
      }
      // The file says nothing about a session: it is not opened as one.
      this.openSession = {
        path,
        sessionId: null,
        fileIdentity: null,
        cwd: null,
        size: 0,
        transcript: null,
        turns: [],
        status: "error",
        error: "This file is not a session of Command Code.",
      };
      cx.notify();
      return;
    }
    if (known && !this.sameEntry(known, meta)) {
      // The row of the list is out of date: the file at that place holds
      // another session now. It is not opened in the place of the session
      // that was chosen, and the list is looked at again.
      await this.staleEntry(cx);
      return;
    }
    const fileIdentity = head_.dev != null ? `${head_.dev}:${head_.ino}` : known?.file ?? null;
    // The project of the session is what the header says. The list knows it
    // as well, but only when it is the same file: a file that was replaced
    // says something else, and what it says is what is shown.
    const sameFile = known && fileIdentity != null && known.file === fileIdentity;
    const openCwd = meta.cwd ?? (sameFile ? known.cwd : null);
    // The focus may have moved while the header was read: the conversation of
    // the project that was here is not shown to the agent that is here now.
    const moved = focused()?.cwd ?? null;
    if (moved !== focus && closes(openCwd, moved)) {
      // The focus moved while the session was opened: what is open is closed
      // with the focus, as it is when the focus moves at any other time.
      this.close();
      cx.notify();
      return;
    }
    if (!shows(openCwd, moved)) {
      // The project of the session is not known and the focus is on a
      // project: the session may be of another one, and it is not shown in
      // the place of a project it may not belong to. The panel says why.
      this.notice = "The project of this session is not known, so it is not shown in the place of the project that is focused.";
      this.close();
      cx.notify();
      return;
    }
    this.notice = null;
    // The session that is open is one thing, and it is said at once: the
    // reading of the file does not hold back the choice of the session.
    this.openSession = {
      path,
      // The identity of the conversation and the identity of the file are
      // two things, and they are kept apart: a file that was replaced may
      // hold another session, and it is checked before it is shown.
      sessionId: meta.id ?? null,
      fileIdentity,
      // The identity of the file that the scan found at the place of the
      // session: when it is not the one that is open, the file was replaced,
      // and it is checked before anything of it is shown.
      pendingIdentity: null,
      size: Number(head_.size ?? known?.size) || 0,
      cwd: openCwd,
      // The adapter of the format is given to the reader of the file: the
      // file knows nothing of the records of Command Code.
      transcript: transcript(this.firstBytes, adapter.parseRecords, adapter.startsTurn),
      turns: [],
      status: "loading",
      error: null,
    };
    await this.run(() => this.readNow(path, gen));
    // The focus may have moved while the transcript was read: the turns of the
    // session that was here are not shown to the agent that is here now.
    const now = focused()?.cwd ?? null;
    if (now !== moved && closes(openCwd, now)) this.close();
    cx.notify();
  }

  // What a turn says of itself: the model, the tokens and the cost. A field
  // that the transcript does not have is left out.
  usageLine(t, turn) {
    const u = adapter.usage(turn);
    const bits = [];
    if (turn.model) bits.push(turn.model);
    if (u?.output != null) bits.push(`${u.output} out`);
    if (u?.input != null) bits.push(`${u.input} in`);
    if (u?.cost != null) bits.push(`$${u.cost.toFixed(4)}`);
    if (!bits.length) return null;
    return div().text_size(10.5).text_color(t.dim).child(bits.join(" · "));
  }

  listView(t) {
    // What went wrong is said here too, and the list that was there is kept:
    // a scan that failed is not an empty list.
    const notice = [];
    if (this.scanError) {
      notice.push(div().id("timeline-error").px(12).py(8).gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child("The sessions of Command Code could not be read"))
        .child(div().text_size(11).text_color(t.dim).child(String(this.scanError))));
    }
    if (this.listIncomplete) {
      // The list is not whole: the walk of the directory did not finish, and
      // the sessions that were not looked at may be newer than the ones that
      // are shown.
      notice.push(div().id("timeline-incomplete").px(12).py(8).gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child("The list of the sessions is not whole"))
        .child(div().text_size(11).text_color(t.dim).child("The walk of the directory of the sessions did not finish: the sessions that were not looked at may be newer than the ones that are shown.")));
    }
    if (this.listUnreadable > 0) {
      // Some of the files of the projects directory could not be read: what
      // they are, is not known, and the list is not whole because of them.
      notice.push(div().id("timeline-unreadable").px(12).py(8).gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child("The list of the sessions is not whole"))
        .child(div().text_size(11).text_color(t.dim).child(`${this.listUnreadable} file(s) of the sessions could not be read: what they are, is not known.`)));
    }
    if (this.listUnknown > 0) {
      // Some of the files hold no whole line yet: what they are, is not
      // known, and the list of the sessions is not whole because of them.
      notice.push(div().id("timeline-unknown").px(12).py(8).gap(2)
        .child(div().text_size(11.5).text_color(t.muted).child("The list of the sessions is not whole"))
        .child(div().text_size(11).text_color(t.dim).child(`${this.listUnknown} file(s) of the sessions do not have a whole first line yet: what they are, is not known.`)));
    }
    // What the panel says about a session that it does not show: a session
    // whose project is not known is not shown in the place of a project that
    // is focused, and the panel says why.
    if (this.notice) {
      notice.push(div().id("timeline-notice").px(12).py(8).text_size(11).text_color(t.dim).child(this.notice));
    }
    if (!this.sessions.length) {
      return v_flex().id("timeline-empty").flex_1().px(12).py(14).gap(6)
        .child(div().text_size(12).text_color(t.muted).child("No Command Code session here"))
        .child(div().text_size(11).text_color(t.dim).child(`Command Code keeps its sessions in ${ROOT()}. Nothing else is read: a MiniMax session cannot be read.`))
        .children(notice);
    }
    const rows = this.shown().map(s => {
      const here = this.focusCwd && s.cwd === this.focusCwd;
      return h_flex().id(`session-${s.path}`).h(42).px(10).gap(8).flex_none().items_center().rounded(7)
        .cursor_pointer().hover(x => x.bg(t.hover))
        .on_click((_e, cx) => this.open(s.path, cx))
        .child(div().flex_none.text_size(11).text_color(t.dim).child(s.startedAt ? String(s.startedAt).slice(11, 16) : "--:--"))
        // The name of the project is the last part of its path, and two
        // projects may have the same name: the whole path is said as well.
        .child(v_flex().min_w(0).flex_1.gap(1)
          .child(div().truncate.text_size(12.5).text_color(t.foreground).child(s.name ?? s.path.split("/").slice(-2).join("/")))
          .when(s.cwd, el => el.child(div().truncate.text_size(10).text_color(t.dim).child(s.cwd))))
        .when(here, el => el.child(div().flex_none.text_size(10.5).text_color(t.accent).child("this project")));
    });
    return v_flex().id("timeline-list").flex_1().min_h(0).overflow_y_scroll().px(6).py(6).gap(1)
      .children([...notice, ...rows])
      .child(Scrollbar.vertical("timeline-list").absolute().inset_0());
  }

  turnsView(t) {
    const open = this.openSession;
    const back = h_flex().id("timeline-back").h(28).px(10).gap(6).flex_none().items_center().rounded(7)
      .cursor_pointer().hover(x => x.bg(t.hover)).text_color(t.muted)
      .on_click((_e, cx) => { this.close(); cx.notify(); })
      .child(svg("mods/workspace-chrome/chevron-left.svg").size(10).flex_none())
      .child(div().text_size(11.5).child("Sessions"));
    // What went wrong is said here too, and the turns that were read are kept.
    const notice = [];
    if (open?.error) notice.push(div().text_size(11).text_color(t.dim).child(String(open.error)));
    // What the panel says about a session: it is said here too, and the
    // panel does not hide it behind the conversation that is open.
    if (this.notice) notice.push(div().id("timeline-notice").text_size(11).text_color(t.dim).child(this.notice));
    // What is on the screen is from the last read: it is said, so that it is
    // not taken for what the file says now.
    if (open?.status === "stale") notice.push(div().text_size(11).text_color(t.dim).child("What is shown is from the last read: the file could not be read."));
    // The file was not read whole: the bound of the work of one poll was
    // reached, and the rest of it is read by the polls that follow.
    if (open?.status === "partial") notice.push(div().text_size(11).text_color(t.dim).child("This transcript is not read whole yet: the rest of it is read by the polls that follow."));
    // The beginning of the history was let go: it is said, so that the turn
    // that is shown is not taken for a whole one.
    if (open?.transcript?.snapshot?.().truncated) {
      notice.push(div().text_size(11).text_color(t.dim).child("The beginning of this history is not shown: it is longer than the panel keeps."));
    }
    const body = open?.status === "unavailable"
      ? v_flex().px(12).py(14).gap(6)
        .child(div().text_size(12).text_color(t.muted).child("This session is not there any more"))
        .child(div().text_size(11).text_color(t.dim).child("The file of the session is gone: nothing else is shown in its place."))
      : open?.status === "replaced"
      ? v_flex().px(12).py(14).gap(6)
        .child(div().text_size(12).text_color(t.muted).child("This file holds another session now"))
        .child(div().text_size(11).text_color(t.dim).child("The file of the session was replaced: the conversation that was open is not shown in its place."))
      : open?.turns?.length
      ? open.turns.map((turn, i) => v_flex().id(`turn-${i}`).w_full().px(12).py(9).gap(4)
        .when(i > 0, el => el.border_t(1).border_color(t.border))
        .child(div().text_size(12.5).text_color(t.muted).whitespace_normal().child(turn.question || "(no question recorded)"))
        .child(turn.answer
          ? div().text_size(12.5).text_color(t.foreground).whitespace_normal().child(turn.answer)
          : div().text_size(11.5).text_color(t.dim).child(turn.tools
            ? `The agent used ${turn.tools} tools and has not written an answer yet.`
            : "The turn has not finished yet: Command Code writes the answer when the turn is done."))
        .when(turn.tools > 0 && Boolean(turn.answer), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`${turn.tools} tools`)))
        .child(this.usageLine(t, turn)))
      : v_flex().px(12).py(14).gap(6)
        .child(div().text_size(12).text_color(t.muted).child(open?.status === "loading" || open?.status === "partial" ? "The session is being read" : "This session has no turn yet"))
        .child(div().text_size(11).text_color(t.dim).child("Command Code writes a turn when it is done."));
    return v_flex().id("timeline-turns").flex_1().min_h(0).overflow_y_scroll()
      .child(h_flex().flex_none.px(6).pt(6).child(back))
      .child(v_flex().w_full().flex_1.min_h(0).children([...notice, body]))
      .child(Scrollbar.vertical("timeline-turns").absolute().inset_0());
  }

  render(cx) {
    const t = theme();
    const head = h_flex().id("timeline-head").h(32).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_medium().text_size(12.5).child("Timeline"))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).child("Command Code"));
    return v_flex().id("timeline-root").size_full().bg(t.background).text_size(12.5)
      .child(head)
      .child(this.openSession ? this.turnsView(t) : this.listView(t));
  }
}
