#!/usr/bin/env python3
"""The files of the sessions of Command Code.

The Timeline panel reads the sessions of Command Code.  This helper is the
part of that work that touches the filesystem: it finds the files of the
sessions, it reads the first line of them, and it reads the bytes of a file
from a place on.  It knows nothing of the format of a session - the adapter
of the panel knows that.

Every answer is one line of JSON, so that a path with a tab or a newline in
its name cannot be mistaken for another path.

  session.py scan ROOT WANTED LIMIT MARKER [FILE...]
  session.py head ROOT FILE [ID]
  session.py tail ROOT FILE FROM [ID] [MODE]

"scan" walks the directory of the projects and says what is in it: the
files, their identity and their first line.  The tree is walked once, the
candidates are sorted once, and the header of a candidate is read until
WANTED sessions are found - a file that is not a session does not count as
one, and it does not stop the walk.  LIMIT is the bound of the candidates
that are looked at; MARKER is the "type" of the record that says that a
file is a session, and the panel names it.  The files that are named after
the place are read all the same: the session that is open is not among the
newest ones, and it is read all the same.

The answer of "scan" says whether the list is whole: "truncated" is true
when the bound of the candidates was reached before the sessions that were
wanted were found, and "incomplete" is true when the walk of the tree did
not finish, or when a file of it was not looked at.  A list that is not
whole is said, and not shown as a whole one.

The tree is not listed again from the beginning at every poll: what was found
in the directories of the projects is kept in a cache of its own, and a
directory that has not changed is not listed again.  The whole tree is
looked at again from time to time.  The cache is an economy and not a
condition: a cache that cannot be written or read is not said, and the scan
is whole without it.  A tree with few directories is walked whole every
time: the walk of it is cheap, and the times of the files of it are fresh.

The walk of the tree is bounded: a tree with more directories than the
budget of the walk is walked in pieces, and the walk goes on at the poll that
follows, from the place where it stopped.  The list of the sessions is not
whole while the walk is not done: there may be a newer session in a
directory that was not visited yet.

The times of the files are read again, and not taken from the cache: a file
that was written to did not change the directory around it, and the list of
the newest sessions is made of the times of the files.  That work is
bounded too: the budget of the files is a budget of its own, and not the
budget of the directories, and the place where the look at the files
stopped - the directory and the file - is kept: the look goes on at the poll
that follows.  The list of the sessions is not whole while a file was not
looked at: a file that was not looked at may be newer than every file that
was.  The number of the files that were looked at is said with the answer,
so that the cost of the scan is measured and not guessed at.

The bounds of the work of a scan are four bounds, and each one is its own:
the bound of the directories of the walk, the bound of the entries of the
directories, the bound of the files whose metadata is looked at, and the
bound of the headers that are read.  A directory with more entries than the
bound of the entries is not listed whole: the entries that were passed over
would have to be passed over again to get past them.  What is in such a
directory is not known, and the list of the sessions is not whole because of
it.  It is not listed again while it does not change, and it is listed again
as soon as it does: a directory that was too big is not left behind, and
what was written to it is found.

The index of the candidates holds the files that are there: a file that was
taken away is let go of it, and the time that is held of a file is the time
that was read, and not the greatest time it ever had.  The directories of
the cache that are not reachable from the root are let go too: a directory
that was taken away is not in the tree of the projects, even when it is in
the cache of it.  A symbolic link inside the tree is not a directory of the
sessions: the walk does not follow it, and what is behind it is not read.

The tree is walked through the directories that are open, and not through
their paths: every directory under the root is opened in the directory
before it, and a link in any of them is not followed.  A link that is at the
place of a directory of the tree is not a directory of the sessions, and
what is behind it is not read - not even when the link is in the middle of
the way to a directory, and not only at its end.  The root of the tree is
the one exception: a symbolic link at the place of the projects is the
projects, and it is followed.

The files of the sessions are opened through the root as well: the header of
a session and the bytes of its transcript are read of the file that is
open, and that file is opened in the directory before it.  A link in the
way of a file of the sessions is not followed either, and the file that is
behind it is not read.

The answer of "scan" says what the walk cost - how many directories were
visited, how many of them were listed again, how many files of them looked
like a candidate, and how many files were looked at - and how many of those
files could not be read: a file whose header could not be read is not a file
that is not a session, and the list of the sessions is not whole because of
it.  A file that holds no whole line yet is such a file too: what it is, is
not known, and it is said with it ("unknown").

The exit code of "scan" says what happened: 0 when the directory was read
(an empty one included - there are no sessions before the first one is
written), 1 when the directory could not be read at all.  A directory that
cannot be walked is not an empty list of sessions, and it is not said to be
one: the walk fails, and the panel keeps the list it had.

The exit code of "head" and of "tail" says what happened: 0 when the file
was read, 1 when it could not be read, 2 when another file is at the place of
the one that was asked for (its bytes are not read at all), 3 when the file
is shorter than the place of the read, and 4 when the command itself was
wrong.  What went wrong is said in the answer of the command, and the kind
of it is said with it: a file that is not there ("missing"), a file that may
not be read ("denied"), and anything else ("other").

The mode "line" of "tail" reads one line: a record of a transcript that is
bigger than the bound of a read is read as one line, with the bound of a
record.  The two bounds are two things, and a record that is bigger than the
bound of a read is not bigger than the bound of a record.
"""

import bisect
import errno
import json
import os
import stat
import sys
import time

NL = b"\n"

# The files that are beside the sessions, and are not sessions themselves.
SIDECARS = (".checkpoints.jsonl", ".prompts.jsonl")

# The flags of the opening of a directory of the tree.  A directory is
# opened, and a link is not followed: the tree of the sessions is walked
# through the directories that are open, and not through their paths.
DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
LINK_FLAGS = getattr(os, "O_NOFOLLOW", 0)
# The flags of the opening of a file of the tree.  A file is opened without
# waiting: a fifo that has no writer would hold the helper for as long as
# the poll lasts, and a transcript is not a fifo.
FILE_FLAGS = os.O_RDONLY | LINK_FLAGS | getattr(os, "O_NONBLOCK", 0)

# How much of the first line of a file is read.  The header of a session is a
# small record, and a line that is longer than this is not one.
HEAD_LIMIT = 1 << 20

# How much of a file is read at once.  A file that grew by a lot between two
# polls is read in pieces: the read is bounded, and the panel asks for the
# rest of it.
MAX_READ = int(os.environ.get("HERDR_SESSION_MAX_READ", 4 << 20))

# How big a record of a transcript may be.  The bound of the read and the
# bound of a record are two things: a record that is bigger than the bound of
# a read is read as one line, and not as a range of bytes.
MAX_RECORD = int(os.environ.get("HERDR_SESSION_MAX_RECORD", 16 << 20))

# How many directories of the tree are visited in one scan.  A tree that is
# bigger than this is walked in pieces: the walk goes on at the poll that
# follows, from the place where it stopped, and the list of the sessions is
# not whole until the walk is done.
DIR_BUDGET = int(os.environ.get("HERDR_SESSION_DIR_BUDGET", 500))

# How many files of the tree are looked at in one scan.  A file is looked at
# when it is found in a directory that changed, and when the time of it is
# read again: the list of the newest sessions is made of the times of the
# files.  The budget of the files is a budget of its own, and not the budget
# of the directories: the work of one poll does not grow with the tree.  The
# place where the look stopped is kept, and the look goes on at the poll that
# follows.
FILE_BUDGET = int(os.environ.get("HERDR_SESSION_FILE_BUDGET", 2000))

# How many entries of the directories of the tree are looked at in one
# scan.  An entry of a directory is a file of the sessions, or a file that
# is not one, or a directory: every one of them is looked at, and the
# number of them is bounded.  A directory with more entries than the bound
# is not listed whole: the entries that were passed over would have to be
# passed over again to get past them, and the bound of the work of a poll
# would not hold.  Such a directory is listed again when it changes, and
# not before: what is in it is found as soon as it is smaller.
ENTRY_BUDGET = int(os.environ.get("HERDR_SESSION_ENTRY_BUDGET", 4000))

# The cache of the tree of the projects: what was found in the directories of
# it, and the time of the files that were found in them.  A directory that has
# not changed is not listed again: the tree of the projects is looked at
# once, and not once for every poll.
CACHE_VERSION = 3

# How long the cache may be before the whole tree is looked at again,
# whatever it says: a file that changed without the directory around it
# changing is found by that look, and not before it.
VERIFY_SECONDS = 60

# How many directories of the tree make it a tree that is worth a cache.  A
# tree with fewer of them is walked whole every time: the walk of it is
# cheap, and the times of the files of it are fresh.  A tree with many of
# them is walked with the cache of it.
BIG_TREE = 100

# The exit codes of the commands.
OK = 0
UNREADABLE = 1
REPLACED = 2
SHORT = 3
USAGE = 4


def say(what):
    """The answer of a command: one line of JSON."""
    sys.stdout.write(json.dumps(what, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def fail(message, code=USAGE):
    """What went wrong is said, and the command says that it failed."""
    sys.stderr.write(message + "\n")
    sys.stderr.flush()
    return code


class NotRegular(OSError):
    """The file at the place of a session is not a regular file.

    A fifo would wait for a writer that may never come, and a device is not
    a transcript.  The file is let go of at once, and the mistake is said.
    """


def kind_of(err):
    """What kind of mistake it was: the file is not there, it may not be
    read, or something else went wrong."""
    if isinstance(err, FileNotFoundError):
        return "missing"
    if isinstance(err, PermissionError):
        return "denied"
    if isinstance(err, OSError) and err.errno == 40:
        # A symbolic link that points at itself: it is not followed.
        return "link"
    if isinstance(err, NotRegular):
        # The file at the place of the session is not a regular file: a fifo
        # or a device is not a transcript.
        return "notregular"
    return "other"


def open_root(root):
    """Open the root of the tree of the sessions.

    A symbolic link at the place of the projects is the projects: it is
    followed here, and only here.
    """
    return os.open(root, DIR_FLAGS)


def open_component(parent_fd, name):
    """Open a directory inside an open directory, without following a link.

    The directory is opened in the directory before it, and not by its path:
    a link in any of the components of a path of the tree is not followed,
    and what is behind it is not read.
    """
    return os.open(name, DIR_FLAGS | LINK_FLAGS, dir_fd=parent_fd)


def relative_to(root, path):
    """The way of a path from the root of the tree.

    None when the path is not under the root: such a path is not a place of
    the tree of the sessions, and it is not opened through the root.
    """
    if not root or not path:
        return None
    try:
        rel = os.path.relpath(path, root)
    except ValueError:
        return None
    if rel == os.curdir or rel == os.pardir or rel.startswith(os.pardir + os.sep):
        return None
    return rel


def open_under(root, rel):
    """Open a directory of the tree that is at `rel` under the root.

    The root is opened, and every component under it is opened in the
    directory before it.  A link in any of them is not followed: the
    opening of it fails, and the directory is let go of.
    """
    fd = open_root(root)
    try:
        for name in rel.split(os.sep):
            if not name or name == os.curdir:
                continue
            nxt = open_component(fd, name)
            os.close(fd)
            fd = nxt
    except OSError:
        os.close(fd)
        raise
    return fd


def open_dir_at(root, path):
    """Open a directory of the tree of the sessions.

    The path of the directory is not walked: the directories of it are
    opened one by one under the root, and a link in any of them is not
    followed.
    """
    rel = relative_to(root, path)
    if rel is None:
        return os.open(path, DIR_FLAGS)
    return open_under(root, rel)


def let_go(err):
    """Is this a directory that is not there, and not a mistake?

    A directory that was taken away, and a link that took the place of one,
    are let go of: what was found in them is let go with them.  Anything
    else - a directory that may not be read - is a mistake of the walk, and
    the walk fails.
    """
    if isinstance(err, FileNotFoundError):
        return True
    return err.errno in (errno.ELOOP, errno.ENOTDIR)


def with_path(err, path):
    """The mistake, and the place of it.

    A directory is opened by its name and not by its path, and the name of
    it alone does not say where it was.
    """
    try:
        return OSError(err.errno, err.strerror or "the directory could not be read", path)
    except (TypeError, ValueError):
        return err


def open_readonly(path):
    """Open a file for reading.  A symbolic link is not followed: a session
    is a file of the projects directory, and not whatever it points at."""
    return open_regular(os.open(path, FILE_FLAGS))


def open_regular(fd):
    """The file that is open is a regular file, and it is kept only then.

    The file is opened without waiting, and it is looked at at once: a fifo
    that has no writer is opened at once too, and it is not a transcript.
    """
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise NotRegular("the file of the session is not a regular file")
    except OSError:
        os.close(fd)
        raise
    return fd


def open_file_at(root, path):
    """Open a file of the tree of the sessions.

    The directories of it are opened under the root, one by one, and the
    file itself is not a link: what is read is a file of the projects, and
    not whatever is behind a link.  The file itself is a regular file too: a
    fifo at the place of a session is not waited for, and not read.
    """
    rel = relative_to(root, path) if root else None
    if rel is None:
        # The file is not under the root of the tree: it is opened as it is.
        return open_readonly(path)
    parent, name = os.path.split(rel)
    fd = open_root(root)
    try:
        for part in parent.split(os.sep):
            if not part or part == os.curdir:
                continue
            nxt = open_component(fd, part)
            os.close(fd)
            fd = nxt
        opened = os.open(name, FILE_FLAGS, dir_fd=fd)
    finally:
        os.close(fd)
    return open_regular(opened)


def read_head(fd):
    """The first line of an open file, and what went wrong if it could not
    be read.

    The state of the first line is said with it: "ok" when it was read,
    "none" when the file holds no whole line yet, "long" when the line is
    too long to be a header, and "decode" when it is not text.
    """
    data = os.pread(fd, HEAD_LIMIT, 0)
    at = data.find(NL)
    if at < 0:
        if len(data) >= HEAD_LIMIT:
            return None, "the first line of the file is too long to be a header", "long"
        return None, None, "none"
    try:
        return data[:at].decode("utf-8"), None, "ok"
    except UnicodeDecodeError:
        return None, "the first line of the file is not text", "decode"


def describe(path, root=None):
    """What is known of one file of the projects directory: its identity,
    its size, and its first line - all of it read of the file that is open.

    The file is opened once: the identity of it and the header of it are of
    the same file, and not of two files that were there one after the other.
    """
    try:
        fd = open_file_at(root, path)
    except OSError as err:
        return {
            "path": path,
            "dev": None,
            "ino": None,
            "mtime": None,
            "size": None,
            "head": None,
            "headState": None,
            "headError": None,
            "error": str(err),
            "kind": kind_of(err),
        }
    try:
        st = os.fstat(fd)
        head, error, head_state = read_head(fd)
        return {
            "path": path,
            "dev": st.st_dev,
            "ino": st.st_ino,
            "mtime": st.st_mtime,
            "size": st.st_size,
            "head": head,
            "headState": head_state,
            "headError": error,
            "error": None,
            "kind": None,
        }
    finally:
        os.close(fd)


def is_session_head(text, marker):
    """Does the first line of a file say that the file is a session?

    The marker is the "type" of the record that says it, and the panel
    names it: this helper knows no format of its own, and it is told which
    one to look for.
    """
    if not text:
        return False
    try:
        rec = json.loads(text)
    except ValueError:
        return False
    return isinstance(rec, dict) and rec.get("type") == marker


def cache_file(root):
    """Where the cache of the tree is kept.  None when there is nowhere to
    keep it: the scan is then done without a cache, and it is whole."""
    given = os.environ.get("HERDR_SESSION_CACHE")
    if given:
        return given
    base = os.environ.get("XDG_CACHE_HOME")
    if not base:
        home = os.environ.get("HOME")
        if not home:
            return None
        base = os.path.join(home, ".cache")
    return os.path.join(base, "herdr", "commandcode-scan.json")


def numbers(what):
    """The numbers of a map of the cache: what is not a number is not kept."""
    out = {}
    for key, value in (what or {}).items():
        try:
            out[str(key)] = int(value)
        except (TypeError, ValueError):
            continue
    return out


def read_cache(path, root):
    """The cache of the tree: what was found in the directories of it, and
    when they were looked at.  A cache that cannot be read is no cache: the
    tree is looked at whole, and the cache is written again."""
    empty = {"root": root, "scans": 0, "written": 0.0, "count": 0, "dirs": {},
             "pending": [], "queue": [], "at": {}, "top": {}, "verified": 0.0}
    if not path:
        return empty
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return empty
    if not isinstance(data, dict) or data.get("version") != CACHE_VERSION:
        return empty
    if data.get("root") != root:
        return empty
    dirs = data.get("dirs")
    if not isinstance(dirs, dict):
        dirs = {}
    pending = data.get("pending")
    if not isinstance(pending, list):
        pending = []
    # The directories whose files are to be looked at, and the place in the
    # files of each of them where the look stopped.
    queue = data.get("queue")
    if not isinstance(queue, list):
        queue = []
    at = data.get("at")
    if not isinstance(at, dict):
        at = {}
    # The newest candidates that are known: the times of the files that
    # were looked at.
    top = data.get("top")
    if not isinstance(top, dict):
        top = {}
    return {
        "root": root,
        "scans": int(data.get("scans") or 0),
        "written": float(data.get("written") or 0.0),
        "count": int(data.get("count") or 0),
        "dirs": dirs,
        "pending": [str(p) for p in pending],
        "queue": [str(q) for q in queue],
        "at": {str(k): str(v) for k, v in at.items()},
        "top": numbers(top),
        # When the whole of the tree was looked at last: the tree is looked
        # at again from time to time, whatever the times of the directories
        # say.
        "verified": float(data.get("verified") or 0.0),
    }


def write_cache(path, cache):
    """The cache is written where it is read, and in one piece: a file that
    is written in parts is not a cache, and the next scan does without one."""
    if not path:
        return
    try:
        where = os.path.dirname(path)
        if where:
            os.makedirs(where, exist_ok=True)
        tmp = "%s.%d.tmp" % (path, os.getpid())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(cache, fh)
        os.replace(tmp, path)
    except (OSError, TypeError, ValueError):
        # The cache is an economy and not a condition: a cache that cannot
        # be written is not said, and the scan is whole without it.
        pass


def list_dir(fd, known, problems, state):
    """What is in one directory: the directories under it, and the files of
    it that look like a session, with the time and the size of them.

    The files that are already known are not looked at again: their times
    are read again by the look at the files, and not here.  Only the new
    ones are looked at, and their number is bounded: a directory with a very
    great number of files is listed in pieces, and it is listed again at the
    poll that follows.

    The entries of the directory are bounded as well: an entry of a
    directory is a file of the sessions, or a file that is not one, or a
    directory, and every one of them is looked at.  A directory with more
    entries than the bound is not listed whole, and what is in it is not
    known.  It is listed again when it changes, and the flag of it is the
    flag of the listing that was made now.
    """
    subdirs = []
    files = {}
    # The files whose time was read now.
    fresh = set()
    more = False
    # Why the directory was not listed whole: the entries of it, or the
    # files of it.
    cut = None
    try:
        with os.scandir(fd) as it:
            for entry in it:
                if state["entries"] <= 0:
                    # The bound of the entries is reached: the directory is
                    # not listed whole, and it is not listed again until the
                    # whole tree is looked at again.  The entries that were
                    # passed over would have to be passed over again to get
                    # past them.
                    more = True
                    cut = "entries"
                    break
                state["entries"] -= 1
                state["seen"] += 1
                name = entry.name
                # A name that begins with a dot is not a name of the
                # sessions: the time of the walk is not spent there.
                if name.startswith("."):
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        subdirs.append(name)
                        continue
                    if not name.endswith(".jsonl") or name.endswith(SIDECARS):
                        continue
                    old = known.get(name)
                    if old is not None:
                        # The file is known: its time is read again by the
                        # look at the files, and not here.
                        files[name] = old
                        continue
                    if state["budget"] <= 0:
                        # The bound of the look at the files is reached: the
                        # directory is not listed whole, and it is listed
                        # again at the poll that follows.
                        more = True
                        cut = "files"
                        break
                    st = entry.stat(follow_symlinks=False)
                except OSError as err:
                    problems.append(err)
                    continue
                # A symbolic link is not a session file, and a directory that
                # is named like one is not a file at all.
                if not stat.S_ISREG(st.st_mode):
                    continue
                files[name] = [st.st_mtime_ns, st.st_size]
                fresh.add(name)
                state["budget"] -= 1
                state["checked"] += 1
    except OSError as err:
        # The directory may not be read: the walk failed, and what was found
        # before is not the whole of the sessions.
        problems.append(err)
    if more:
        # The directory was not listed whole: the files that were not looked
        # at may be there, and they are kept until the look says that they
        # are gone.
        for name, meta in known.items():
            files.setdefault(name, meta)
    # The files are kept in order: the look at the files goes through them in
    # that order, and the place where it stopped is kept.
    files = {name: files[name] for name in sorted(files)}
    return subdirs, files, fresh, more, cut


def walk_tree(root, cache, verify, problems, state):
    """The tree of the sessions: the directories of it, and what is in them.

    The tree is walked once.  A directory that has not changed is not listed
    again: what was found in it is taken from the cache.  The whole tree is
    looked at again from time to time, so that a file that changed without
    the directory around it changing is found.

    The directories of the tree are opened, and not walked to by their
    paths: a link in the way of a directory is not followed, and what is
    behind it is not read.

    A directory that is bigger than the bound of the entries is not listed
    again while it does not change, and it is listed again as soon as it
    does: what was written to it is found, and the list of the sessions is
    whole once more when it is smaller than the bound.

    The walk is bounded: a tree with more directories than the budget of it
    is walked in pieces, and the walk goes on at the poll that follows, from
    the place where it stopped.  The place is kept in the cache, and the list
    of the sessions is not whole while the walk is not done.
    """
    known = cache["dirs"]
    # Where the walk stopped: the directories that were not visited yet.
    pending = list(cache.get("pending") or [])
    if not pending:
        pending = [root]
    fresh = {}
    # The directories that were listed this time: the files of them are to
    # be looked at again.
    listed_dirs = []
    # The files whose time was read now, by the directory they are in.
    fresh_files = {}
    # The directories that were not listed whole: they are listed again at
    # the poll that follows.
    again = []
    # The directories that are not there any more: they are let go, and not
    # looked for again.
    gone = []
    # How many directories of the tree were visited.
    walked = 0
    # How many of them were listed again.
    listed = 0
    # How many of them were taken from the cache.
    reused = 0
    while pending:
        if DIR_BUDGET > 0 and walked >= DIR_BUDGET:
            # The budget of the walk is used up: the walk goes on at the poll
            # that follows, and the list of the sessions is not whole until
            # the walk is done.
            break
        if state["entries"] <= 0:
            # The budget of the entries of the directories is used up: the
            # walk goes on at the poll that follows.
            break
        base = pending.pop()
        walked += 1
        try:
            # The directory is opened, and not walked to by its path: the
            # directories of it are opened one by one under the root, and a
            # link in any of them is not followed.  What is behind such a
            # link is not read.
            fd = open_dir_at(root, base)
        except OSError as err:
            if let_go(err):
                # The directory is not there any more, or a link took the
                # place of it: it is let go, and it is not a mistake.
                gone.append(base)
            else:
                problems.append(with_path(err, base))
            continue
        try:
            st = os.fstat(fd)
            entry = known.get(base)
            readable = bool(st.st_mode & 0o444)
            # The identity of a directory is its device and its inode: a
            # directory that was replaced is another directory, and its
            # time may be the same.
            same = (entry is not None and entry.get("dev") == st.st_dev
                    and entry.get("ino") == st.st_ino
                    and entry.get("mtime") == st.st_mtime_ns)
            if entry is not None and not verify and readable and same and not entry.get("more"):
                # The directory has not changed: what was found in it is
                # what is found in it now.
                reused += 1
                fresh[base] = entry
            elif entry is not None and not verify and readable and same and entry.get("oversize"):
                # The directory is bigger than the bound of the entries:
                # it is not listed again while it does not change, and what
                # is in it is not known.  The list of the sessions is not
                # whole because of it.  When it changes, it is listed
                # again, and what is in it is found then.
                reused += 1
                fresh[base] = entry
            else:
                # The directory changed, or the whole tree is looked at
                # again: it is listed, and what is in it is found.
                listed += 1
                listed_dirs.append(base)
                old = entry or {}
                subdirs, files, names, more, cut = list_dir(fd, old.get("files") or {}, problems, state)
                fresh_files[base] = names
                # A directory is bigger than the bound of the entries when
                # the listing of it was cut short: it is what the listing
                # of it says now, and not what it said before.
                oversize = cut == "entries"
                if more:
                    # The directory is not listed whole: the files that
                    # were not looked at may be there, and the list of the
                    # sessions is not whole because of it.
                    if cut != "entries":
                        # A directory that is bigger than the bound of the
                        # entries is not listed again: the entries that
                        # were passed over would have to be passed over
                        # again to get past them.
                        again.append(base)
                        # The time of the directory is not kept: it is
                        # listed again at the poll that follows.
                        newmtime = old.get("mtime")
                    else:
                        # The time of the directory is the time that was
                        # read now: a change of it is noticed, and the
                        # directory is listed again.
                        newmtime = st.st_mtime_ns
                else:
                    newmtime = st.st_mtime_ns
                # The directories under it are kept, and the ones that are
                # seen now are added: a directory that was not listed whole
                # may hold directories that were not seen.
                subs = set(old.get("subdirs") or []) | set(subdirs)
                entry = {"mtime": newmtime, "subdirs": sorted(subs), "files": files,
                        "more": more, "oversize": oversize,
                        "dev": st.st_dev, "ino": st.st_ino}
                fresh[base] = entry
        finally:
            os.close(fd)
        for name in entry.get("subdirs") or []:
            pending.append(os.path.join(base, name))
    # The directories that were not listed whole are looked at again at the
    # poll that follows, and not at this one.
    pending.extend(again)
    return fresh, pending, gone, walked, listed, reused, listed_dirs, fresh_files


def top_add(top, path, mtime, limit):
    """One file is a candidate, and it is put among the newest ones.

    Only the newest candidates are kept, and only as many of them as the
    bound allows: the list of the candidates is not kept whole, and it is
    not sorted whole either.

    The time of the file is the time that was read now: the index holds the
    state of the files, and not the greatest time a file ever had.
    """
    top[path] = int(mtime)
    if limit > 0 and len(top) > limit * 2:
        # The newest candidates are kept, and the older ones are let go.
        keep = sorted(top.items(), key=lambda row: (row[1], row[0]), reverse=True)[:limit]
        top.clear()
        top.update(keep)


def reachable_dirs(listing, root):
    """The directories of the tree that are reachable from the root.

    A directory that was taken away is not in the tree of the projects any
    more, even when it is in the cache of it: the directories under it are
    let go with it, and what was found in them is not a candidate.
    """
    seen = set()
    stack = [root]
    while stack:
        base = stack.pop()
        if base in seen:
            continue
        seen.add(base)
        entry = listing.get(base) or {}
        for name in entry.get("subdirs") or []:
            stack.append(os.path.join(base, name))
    return seen


def look_at_files(root, listing, cache, state, limit, problems):
    """The times of the files of the tree are read again.

    A file that was written to did not change the directory around it, and
    the list of the newest sessions is made of the times of the files.  The
    work is bounded: as many files are looked at as the bound allows, and
    the place where the look stopped - the directory and the file in it - is
    kept: the look goes on at the poll that follows.

    The list of the sessions is not whole while a file was not looked at: a
    file that was not looked at may be newer than every file that was.
    """
    queue = cache.setdefault("queue", [])
    at = cache.setdefault("at", {})
    top = cache.setdefault("top", {})
    # What is left of the bound of the look at the files.
    budget = state["budget"]
    checked = 0
    if not queue:
        # The look is at its beginning: it begins again at the first
        # directory of the tree.
        queue[:] = sorted(listing.keys())
        at.clear()
    while queue and checked < budget:
        base = queue[0]
        entry = listing.get(base)
        if entry is None:
            # The directory is not there any more: it is let go.
            queue.pop(0)
            at.pop(base, None)
            continue
        files = entry.get("files") or {}
        names = list(files.keys())
        # The place where the look stopped: the name of the last file that
        # was looked at.  The name and not the number of it: a file that was
        # added or taken away does not move the place.
        last = at.get(base, "")
        i = bisect.bisect_right(names, last) if last else 0
        # The directory is opened once: the files of it are looked at
        # through it, and not through their paths.  A link in the way of a
        # directory of the tree is not followed, and the files of it are not
        # looked at.
        try:
            fd = open_dir_at(root, base)
        except OSError as err:
            if let_go(err):
                # The directory is not there any more, or a link took the
                # place of it: it is let go, and the files of it are not
                # candidates any more.
                for name in files:
                    top.pop(os.path.join(base, name), None)
                listing.pop(base, None)
                queue.pop(0)
                at.pop(base, None)
            else:
                # The directory may not be read: the look at the files fails,
                # and what was found is not the whole of it.
                problems.append(with_path(err, base))
                return checked, top
            continue
        try:
            while i < len(names) and checked < budget:
                name = names[i]
                i += 1
                checked += 1
                state["checked"] += 1
                at[base] = name
                path = os.path.join(base, name)
                try:
                    # A symbolic link is not a session file: the link
                    # itself is looked at, and not what it points at.
                    st = os.stat(name, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    # The file is not there any more: it is not a candidate.
                    files.pop(name, None)
                    top.pop(path, None)
                    continue
                except OSError:
                    # The file could not be looked at: it may not be read,
                    # and what it is, is not known.
                    continue
                if not stat.S_ISREG(st.st_mode):
                    files.pop(name, None)
                    top.pop(path, None)
                    continue
                files[name] = [st.st_mtime_ns, st.st_size]
                top_add(top, path, st.st_mtime_ns, limit)
        finally:
            os.close(fd)
        if i >= len(names):
            # The files of the directory were all looked at: it is let go,
            # and the look of it begins again at the next turn of the look.
            queue.pop(0)
            at.pop(base, None)
    return checked, top


def candidates_of(top, limit):
    """The candidate files of the tree, newest first.

    Only the newest candidates are kept, and only as many of them as the
    bound allows: the list of the candidates is not kept whole, and it is
    not sorted whole either.
    """
    rows = sorted(top.items(), key=lambda row: (row[1], row[0]), reverse=True)
    if limit > 0 and len(rows) > limit:
        rows = rows[:limit]
    return [(mtime, path) for path, mtime in rows]


def scan(root, wanted, limit, marker, extras):
    """The files of the sessions of Command Code, newest first.

    The tree is walked once, and the header of a candidate is read until the
    sessions that were wanted are found: a file of the projects directory that
    is not a session does not count as one, and it does not stop the walk.
    LIMIT is the bound of the candidates that are kept, and a bound that is
    reached says that the list is not whole.

    A directory that cannot be walked is not an empty list of sessions: the
    walk fails, and nothing is said about the sessions of it.
    """
    try:
        st = os.stat(root)
    except FileNotFoundError:
        # There are no sessions before the first one is written: an empty
        # list is what the directory holds, and not a mistake.  The files
        # that are named after the place are looked at all the same: the
        # session that is open may be gone with it, and the panel is told
        # so.
        say({"files": [describe(path) for path in extras], "sessions": 0,
             "more": False, "truncated": False, "incomplete": False,
             "unreadable": 0, "unknown": 0, "walked": 0, "listed": 0,
             "reused": 0, "candidates": 0, "checked": 0, "entries": 0})
        return OK
    except OSError as err:
        # The directory may not be looked at - its parent may not be read,
        # for instance.  That is not an empty list of sessions.
        return fail("the sessions could not be read: %s" % err, UNREADABLE)
    if not stat.S_ISDIR(st.st_mode):
        return fail("%s is not a directory" % root, UNREADABLE)

    where = cache_file(root)
    cache = read_cache(where, root)
    # A tree with few directories is walked whole every time: the walk of it
    # is cheap, and the times of the files of it are fresh.  A tree with many
    # of them is walked with the cache of it, and the whole of it is looked
    # at again from time to time.
    now = time.time()
    verify = len(cache["dirs"]) < BIG_TREE or now - cache["verified"] >= VERIFY_SECONDS
    problems = []
    # The bound of the look at the files of the tree: how many of them are
    # looked at in this scan.  The files that are found in a directory that
    # changed and the times of the files that are known are two looks at the
    # files, and they share the bound of it: the work of one poll does not
    # grow with the tree.
    state = {"budget": FILE_BUDGET, "checked": 0,
             "entries": ENTRY_BUDGET, "seen": 0}
    # Whether the walk of the tree was in the middle when the last scan
    # ended: the place where it stopped is let go when the walk is done, and
    # the walk of the tree begins again.
    was_pending = bool(cache.get("pending"))
    (fresh, pending, gone, walked, listed, reused, listed_dirs,
     fresh_files) = walk_tree(root, cache, verify, problems, state)
    if problems:
        return fail("the sessions could not be read: %s" % problems[0], UNREADABLE)

    # What is known of the tree: the directories that were looked at now, and
    # the ones that were looked at before.
    listing = dict(cache["dirs"])
    listing.update(fresh)
    for base in gone:
        # The directory is not there any more: what was found in it is let
        # go with it.
        listing.pop(base, None)
    # The directories that are not reachable from the root are let go too: a
    # directory that was taken away is not in the tree of the projects, even
    # when it is in the cache of it.
    keep = reachable_dirs(listing, root)
    unreachable = [base for base in listing if base not in keep]
    for base in unreachable:
        listing.pop(base, None)
    pending = [base for base in pending if base in keep]
    # The files of the directories that changed are candidates as well: their
    # times were read when they were found.
    top = cache.setdefault("top", {})
    # The files that are not there any more are not candidates: the paths
    # that are in the index and not in the tree are let go.
    for base in gone + unreachable:
        prefix = base + os.sep
        for path in [p for p in top if p.startswith(prefix)]:
            top.pop(path, None)
    # The candidates are grouped by the directory they are in, so that the
    # files of a directory that was listed again are compared with what was
    # found in it.
    by_dir = {}
    for path in list(top.keys()):
        base, name = os.path.split(path)
        by_dir.setdefault(base, set()).add(name)
    for base in listed_dirs:
        entry = listing.get(base) or {}
        names = set((entry.get("files") or {}).keys())
        # A file that was taken away is not a candidate any more: the index
        # holds the files that are there.
        for name in by_dir.get(base, set()) - names:
            top.pop(os.path.join(base, name), None)
        # The files whose time was read now are candidates: their time is
        # the time that was read, and not the time that was remembered.
        for name in fresh_files.get(base, ()):
            meta = (entry.get("files") or {}).get(name)
            if meta:
                top_add(top, os.path.join(base, name), meta[0], limit)
    # The times of the files are read again, and the work of it is bounded:
    # the place where the look stopped is kept, and the look goes on at the
    # poll that follows.
    checked, top = look_at_files(root, listing, cache, state, limit, problems)
    if problems:
        # The look at the files did not finish: the list of the sessions is
        # not whole, and it is not said to be one.
        return fail("the sessions could not be read: %s" % problems[0], UNREADABLE)
    # How many files of the tree were looked at in this scan: the ones that
    # were found in a directory that changed, and the times of the ones that
    # are known.
    checked = state["checked"]
    candidates = candidates_of(top, limit)
    # How many files of the tree are known: they are the ones that were
    # found in the directories of it.
    found = sum(len((entry.get("files") or {})) for entry in listing.values())
    unreadable = 0
    # How many of the candidates do not say yet what they are: a file that
    # holds no whole line yet is not a file that is not a session.
    unknown = 0
    if problems:
        return fail("the sessions could not be read: %s" % problems[0], UNREADABLE)

    files = []
    seen = set()
    sessions = 0
    truncated = False
    for _mtime, path in candidates:
        info = describe(path, root)
        if info.get("error") is not None:
            # The file could not be read: what it is, is not known, and it is
            # not a file that is not a session.  The list of the sessions is
            # not whole because of it, and it is said so.
            unreadable += 1
            continue
        if info.get("headState") in ("long", "decode"):
            # The header of the file is there and is not text: what the file
            # is, is not known either, and the list of the sessions is not
            # whole because of it.
            unreadable += 1
            continue
        if info.get("headState") == "none":
            # The file holds no whole line yet: what it is, is not known, and
            # the list of the sessions is not whole because of it.
            unknown += 1
            continue
        if is_session_head(info.get("head"), marker):
            files.append(info)
            seen.add(path)
            sessions += 1
            if sessions >= wanted:
                # The newest sessions are found: the list is whole, and the
                # files that are older are not looked at.
                break
    # The walk of the tree did not finish: there may be a newer session in a
    # directory that was not visited yet, and the list is not whole.
    incomplete = bool(pending)
    # The look at the files did not finish: a file that was not looked at may
    # be newer than every file that was, and the list of the sessions is not
    # whole because of it.
    if cache.get("queue"):
        incomplete = True
    # A directory that was not listed whole: what is in it is not known, and
    # the list of the sessions is not whole because of it.
    if any(entry.get("more") for entry in listing.values()):
        incomplete = True
    # The walk of the tree is done: the whole of it was looked at, and the
    # time of that look is kept, so that the next look at it is not at once.
    verified_changed = False
    if not pending and now - cache["verified"] >= VERIFY_SECONDS:
        cache["verified"] = now
        verified_changed = True
    if incomplete or (limit > 0 and found > limit and sessions < wanted):
        # More candidates are in the tree than the bound allows: the list is
        # not whole, and it is said so.
        truncated = True
    for path in extras:
        if path in seen:
            continue
        info = describe(path, root)
        if info.get("error") is not None and info.get("kind") != "missing":
            # The file of the session that is open could not be read: what it
            # is, is not known, and the list of the sessions is not whole
            # because of it.  A file that is not there any more is not a
            # mistake: the session that was open is closed with it.
            unreadable += 1
        files.append(info)
    # The cache of the tree is what was found in it: a directory that has not
    # changed is not listed again at the next poll.
    cache["dirs"] = listing
    cache["pending"] = pending
    cache["queue"] = cache.get("queue") or []
    cache["at"] = cache.get("at") or {}
    cache["top"] = top
    cache["scans"] += 1
    cache["count"] = len(listing)
    if pending or was_pending or verified_changed or checked or listed:
        # The place where the walk stopped, and the place where the look at
        # the files stopped, are kept: the walk and the look go on at the
        # poll that follows.
        cache["written"] = now
        write_cache(where, {"version": CACHE_VERSION, "root": root,
                            "scans": cache["scans"], "written": now,
                            "count": len(listing), "dirs": listing,
                            "pending": pending, "queue": cache["queue"],
                            "at": cache["at"], "top": top,
                            "verified": cache["verified"]})
    say({"files": files, "sessions": sessions, "more": truncated, "truncated": truncated,
         "incomplete": incomplete,
         "unreadable": unreadable, "unknown": unknown, "walked": walked,
         "listed": listed, "reused": reused, "candidates": found,
         "checked": checked, "entries": state["seen"]})
    return OK


def head(root, path, want):
    """The first line of one file: the header of a session.

    The file is opened once, and the header of it is read of the file that
    is open: the identity of it and the header of it are of one file.

    The file is opened through the root of the tree of the sessions, and
    not by its path: a link in the way of it is not followed, and the file
    that is behind such a link is not read.
    """
    try:
        fd = open_file_at(root, path)
    except OSError as err:
        say({"head": None, "headState": None, "headError": None, "error": str(err), "kind": kind_of(err),
             "dev": None, "ino": None, "size": None, "mtime": None})
        return OK
    try:
        st = os.fstat(fd)
        got = "%d:%d" % (st.st_dev, st.st_ino)
        if want and got != want:
            # Another file is at the place of the one that was asked for: its
            # header is not read at all.
            return REPLACED
        text, error, head_state = read_head(fd)
        say({"head": text, "headState": head_state, "headError": error, "error": None, "kind": None,
             "dev": st.st_dev, "ino": st.st_ino, "size": st.st_size, "mtime": st.st_mtime})
        return OK
    finally:
        os.close(fd)


def pread_all(fd, count, at):
    """Read exactly what was asked for, or as much of it as there is.

    The bytes are gathered in a buffer that grows, and not by putting one
    piece of the file after the other: a big file is not copied over and
    over again on the way.
    """
    out = bytearray()
    while len(out) < count:
        chunk = os.pread(fd, count - len(out), at + len(out))
        if not chunk:
            break
        out += chunk
    return bytes(out)


def tail(root, path, frm, want, mode=""):
    """The bytes of a file from a place on, and where the last whole line ends.

    The bytes are read of the file that is open, and not of the path: the
    identity of the file is checked in the same operation that reads it, and
    another file at the place of it is not read at all.

    The file is opened through the root of the tree of the sessions, and
    not by its path: a link in the way of it is not followed, and the file
    that is behind such a link is not read.

    At most MAX_READ bytes are read at once: a file that grew a lot between
    two polls is read in pieces, and the answer says that there is more of
    it to read.

    The mode "line" reads one line, and the bound of it is the bound of a
    record: a record that is bigger than the bound of a read is read as one
    line, and not as a range of bytes.  A record that is bigger than the
    bound of a record is not read, and the panel is told why.
    """
    if frm < 0:
        return fail("the place of the read is negative", USAGE)
    try:
        fd = open_file_at(root, path)
    except OSError as err:
        say({"error": str(err), "kind": kind_of(err)})
        return UNREADABLE
    try:
        st = os.fstat(fd)
        got = "%d:%d" % (st.st_dev, st.st_ino)
        if want and got != want:
            return REPLACED
        size = st.st_size
        if frm > size:
            # The file is shorter than the place of the read: it is another
            # file, or it was written from its beginning.
            say({"error": "the file is shorter than the place of the read", "kind": "short",
                 "size": size, "dev": st.st_dev, "ino": st.st_ino})
            return SHORT
        if mode == "line":
            return tail_line(fd, frm, size, st)
        wanted = size - frm
        take = wanted if wanted < MAX_READ else MAX_READ
        data = b"" if take == 0 else pread_all(fd, take, frm)
        if len(data) < take:
            # The file was shortened while it was read: what was read of it
            # is not the whole of it.
            say({"error": "the file was shortened while it was read", "kind": "short",
                 "size": size, "dev": st.st_dev, "ino": st.st_ino})
            return SHORT
        # There is more of the file to read when the read was cut short by
        # the bound of it: the file holds more bytes than were read.
        more = (frm + take) < size
        # Whether the range starts in the middle of a line: the byte before it
        # says so.
        first = False
        if frm > 0 and data:
            first = os.pread(fd, 1, frm - 1) != NL
        at = data.rfind(NL)
        if at < 0:
            # The range holds no whole line at all: it is one line that is not
            # whole yet.
            say({"end": frm, "state": "none", "first": first, "text": "",
                 "damaged": False, "more": more,
                 "size": size, "dev": st.st_dev, "ino": st.st_ino})
            return OK
        # The first line of the range is not whole when the range starts in the
        # middle of one: the lines that are whole are the ones after it.
        start = (data.find(NL) + 1) if first else 0
        whole = data[start:at + 1]
        if not whole.strip(NL):
            # The range holds no whole line: it holds no content at all. The
            # only newline of it ends the line that was cut off, or it is an
            # empty line, and an empty line is not a record.
            say({"end": frm, "state": "none", "first": first, "text": "",
                 "damaged": False, "more": more,
                 "size": size, "dev": st.st_dev, "ino": st.st_ino})
            return OK
        end = frm + at + 1
        # The range is whole when it ends where the file ends: the last line
        # of it is a whole line.  A range that ends before the end of the
        # file is a tail: there is more of the file to read, or the last line
        # of it is not whole yet.
        state = "whole" if end == size else "tail"
        try:
            text = whole.decode("utf-8")
            damaged = False
        except UnicodeDecodeError:
            # The line holds bytes that are not text: the text of it is said
            # with the broken character in the place of it, and the panel is
            # told that something was not text.
            text = whole.decode("utf-8", "replace")
            damaged = True
        say({"end": end, "state": state, "first": first, "text": text,
             "damaged": damaged, "more": more,
             "size": size, "dev": st.st_dev, "ino": st.st_ino})
        return OK
    finally:
        os.close(fd)


def tail_line(fd, frm, size, st):
    """One line of a file, with the bound of a record.

    The line is the record that was too big for the bound of a read.  It is
    read whole, and the place where the next read starts is said with it.
    A record that is not whole yet - the file ends in the middle of it - is
    not read, and it is read again when it is whole.  A record that is bigger
    than the bound of a record is not read at all, and the panel is told what
    the bound is.
    """
    # The beginning of the line: it is the place of the read, unless the
    # place is in the middle of a line.  Then the beginning of the line is
    # looked for, and it is not further back than the bound of a record.
    start = frm
    if frm > 0 and os.pread(fd, 1, frm - 1) != NL:
        left = min(MAX_RECORD, frm)
        at = frm
        start = None
        while left > 0:
            take = min(65536, left)
            chunk = os.pread(fd, take, at - take)
            if not chunk:
                # The beginning of the file is reached: the line begins
                # there, and there is no line before it.
                start = 0
                break
            idx = chunk.rfind(NL)
            if idx >= 0:
                start = at - take + idx + 1
                break
            at -= take
            left -= take
        if start is None:
            if at <= 0:
                # The line begins at the beginning of the file: it is read
                # from there, and the bound of it is the bound of a record.
                start = 0
            else:
                # The line is bigger than the bound of a record: it is not
                # read, and the panel is told what the bound is.
                say({"error": "a record of the transcript is bigger than %d bytes and cannot be read" % MAX_RECORD,
                     "kind": "long", "size": size, "dev": st.st_dev, "ino": st.st_ino})
                return OK
    take = size - start
    if take > MAX_RECORD + 1:
        take = MAX_RECORD + 1
    data = b"" if take == 0 else pread_all(fd, take, start)
    if len(data) < take:
        # The file was shortened while it was read: what was read of it is
        # not the whole of it.
        say({"error": "the file was shortened while it was read", "kind": "short",
             "size": size, "dev": st.st_dev, "ino": st.st_ino})
        return SHORT
    at = data.find(NL)
    if at < 0:
        if len(data) > MAX_RECORD:
            # The record is bigger than the bound of a record: it is not read,
            # and the panel is told what the bound is.
            say({"error": "a record of the transcript is bigger than %d bytes and cannot be read" % MAX_RECORD,
                 "kind": "long", "size": size, "dev": st.st_dev, "ino": st.st_ino})
            return OK
        # The record is not whole yet: the file ends in the middle of it, and
        # it is read again when it is whole.
        say({"end": frm, "state": "none", "first": False, "text": "",
             "damaged": False, "more": False,
             "size": size, "dev": st.st_dev, "ino": st.st_ino})
        return OK
    try:
        text = data[:at + 1].decode("utf-8")
        damaged = False
    except UnicodeDecodeError:
        text = data[:at + 1].decode("utf-8", "replace")
        damaged = True
    end = start + at + 1
    say({"end": end, "state": "whole" if end == size else "tail", "first": False,
         "text": text, "damaged": damaged, "more": end < size,
         "size": size, "dev": st.st_dev, "ino": st.st_ino})
    return OK


def main(argv):
    if len(argv) < 3:
        sys.stderr.write("usage: session.py scan|head|tail ...\n")
        return USAGE
    what = argv[1]
    if what == "scan":
        if len(argv) < 6:
            sys.stderr.write("usage: session.py scan ROOT WANTED LIMIT MARKER [FILE...]\n")
            return USAGE
        return scan(argv[2], int(argv[3]), int(argv[4]), argv[5], argv[6:])
    if what == "head":
        if len(argv) < 4:
            sys.stderr.write("usage: session.py head ROOT FILE [ID]\n")
            return USAGE
        want = argv[4] if len(argv) > 4 else ""
        return head(argv[2], argv[3], want)
    if what == "tail":
        if len(argv) < 5:
            sys.stderr.write("usage: session.py tail ROOT FILE FROM [ID] [MODE]\n")
            return USAGE
        want = argv[5] if len(argv) > 5 else ""
        mode = argv[6] if len(argv) > 6 else ""
        return tail(argv[2], argv[3], int(argv[4]), want, mode)
    sys.stderr.write("unknown command: %s\n" % what)
    return USAGE


if __name__ == "__main__":
    sys.exit(main(sys.argv))
