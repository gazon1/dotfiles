// Saving a file on another machine. Herdr's writeTextFile writes on this computer only, so the
// text goes there as arguments of a shell script, run with `sh` through `exec(..., { on })`.
// Nothing is installed there: the script travels with every call.
//
// The file is written as a whole or not at all. The new text is put in a file next to it, and
// only when it is complete does it take the place of the old one, in one step (a rename). The
// file that was read is kept as a copy, byte for byte, and the file is compared with that copy
// before the rename: if it is no longer what was read, the save is stale and nothing is
// written. That comparison is the whole check -- a checksum is 32 bits and says nothing about
// the bytes.
//
//   1. `look`: the file is copied next to it and the copy is sent back. The copy is what the
//      new text is compared with, and later with the file as it is.
//   2. The new text goes into another file next to it, in pieces: one argument can't hold more
//      than about 128 KB on Linux.
//   3. `done`: the file is copied again and compared with the copy of step 1. If it is the
//      same, the new text is written into that copy and the copy takes the name of the file,
//      in one step, so the file is never half written. If it is not the same, the save is
//      stale (17) and nothing is written.
//   4. `drop`: every file this save made is removed. It is called when a save fails.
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
// save without the lock: if it cannot be taken, the save is not made. Where `flock` is there
// (Linux), the lock is a file it holds, and the kernel lets it go when the save is cut off.
// Where it is not (a Mac has none), the lock is a folder of our own: making a folder is
// atomic, so two saves cannot both take it. The number of the save that holds it is written
// in the folder: a lock whose save is gone is taken again, and a lock whose save is still
// running is never taken away from it, however long that save takes. A lock that says nothing
// about a save is never taken either: how old it is says nothing about who holds it.
//
// The copy that takes the place of the file keeps its mode and its owner. When they cannot be
// kept -- a file of another account, for instance -- the save is not made: a file whose
// permissions changed under the one who saved it is worse than a file that was not saved.
import { exec } from "herdr";

// $1: look | part | done | drop   $2: the file   $3: the id of this save
// $4: a piece of text   $5: 1 for the first piece
// 17: the file is not what was expected.
const SCRIPT = `
# The file a link points at: a link is never written over, the file it points at is.
resolve() {
  p=$1
  n=0
  while [ -L "$p" ] && [ "$n" -lt 40 ]; do
    t=$(readlink "$p") || return 1
    case $t in
      /*) p=$t ;;
      *) p=\${p%/*}/$t ;;
    esac
    n=$((n + 1))
  done
  printf %s "$p"
}
# The files of this save: beside the file, so that a rename takes its place in one step.
paths() {
  d=\${1%/*}
  [ -n "$d" ] || d=/
  b=\${1##*/}
  new=$d/.$b.herdr-$2.new
  orig=$d/.$b.herdr-$2.orig
  stage=$d/.$b.herdr-$2.stage
  stage_name=.$b.herdr-$2.stage
}
# A save that is interrupted leaves nothing of itself behind.
cleanup() { rm -f "$new" "$orig" "$stage"; }
case "$1" in
look)
  dst=$2
  if [ -L "$dst" ]; then dst=$(resolve "$dst") || exit 1; fi
  paths "$dst" "$3"
  trap 'cleanup; exit 130' INT
  trap 'cleanup; exit 143' TERM
  trap 'cleanup; exit 129' HUP
  rm -f "$orig"
  if [ -e "$dst" ]; then
    cat -- "$dst" > "$orig" || { cleanup; exit 1; }
    printf 'present %s\n' "$dst"
    cat -- "$orig"
  else
    printf 'absent %s\n' "$dst"
  fi ;;
part|done)
  dst=$2
  if [ -L "$dst" ]; then dst=$(resolve "$dst") || exit 1; fi
  paths "$dst" "$3"
  trap 'cleanup; exit 130' INT
  trap 'cleanup; exit 143' TERM
  trap 'cleanup; exit 129' HUP
  if [ "$5" = 1 ]; then : > "$new" || exit 1; fi
  printf %s "$4" >> "$new" || { cleanup; exit 1; }
  [ "$1" = part ] && exit 0
  # The file is held while it is written, so that two saves of it at once cannot both write.
  # The lock is a file in a folder of our own: a shared /tmp would let anybody else put a file
  # there, and a lock that is not held is no lock at all, so it is taken or the save is not made.
  lockbase=\${XDG_RUNTIME_DIR:-}
  [ -n "$lockbase" ] || lockbase=\${HOME:-}
  if [ -n "$lockbase" ] && [ -d "$lockbase" ] && [ ! -L "$lockbase" ]; then
    lockdir=$lockbase/herdr-locks
  else
    lockdir=/tmp/herdr-locks-$(id -u)
  fi
  [ -L "$lockdir" ] && exit 1
  mkdir -m 700 -p "$lockdir" 2>/dev/null || exit 1
  chmod 700 "$lockdir" 2>/dev/null
  # The folder is ours: one of another account, or a link in place of it, is not used.
  [ -d "$lockdir" ] && [ ! -L "$lockdir" ] || exit 1
  [ "$(ls -dn "$lockdir" | cut -d " " -f 3)" = "$(id -u)" ] || exit 1
  lock=$lockdir/herdr-$(printf %s "$dst" | cksum | cut -d " " -f 1).lock
  # The lock is ours: a link in place of it is never opened, and never written through.
  if [ -L "$lock" ] || [ -L "$lock.d" ]; then exit 1; fi
  if command -v flock >/dev/null 2>&1; then
    # Where flock is there, the lock is a file it holds: the kernel lets it go when the save is
    # cut off.
    if [ ! -e "$lock" ]; then ( set -C; : > "$lock" ) 2>/dev/null || exit 1; fi
    exec 9>"$lock" || exit 1
    flock -x 9 || exit 1
  else
    # Where flock is not there (a Mac has none), the lock is a folder of our own: making a
    # folder is atomic, so two saves cannot both take it. The number of the save that holds it
    # is written in it: a lock whose save is gone is taken again, and a lock whose save is
    # still running is never taken away from it, however long that save takes.
    tries=0
    while :; do
      if mkdir -- "$lock.d" 2>/dev/null; then break; fi
      if [ ! -d "$lock.d" ]; then exit 1; fi
      holder=$(cat -- "$lock.d/pid" 2>/dev/null)
      case $holder in
        '' | *[!0-9]*)
          # The number is not there: the lock says nothing about a save, and how old it is says
          # nothing either. It is not taken.
          ;;
        *)
          # The save that holds the lock is not running any more: the lock is taken again.
          if ! kill -0 "$holder" 2>/dev/null; then
            rm -f -- "$lock.d/pid" 2>/dev/null
            rmdir -- "$lock.d" 2>/dev/null
          fi
          ;;
      esac
      tries=$((tries + 1))
      if [ "$tries" -gt 60 ]; then echo "Another save of this file is in progress" >&2; exit 1; fi
      sleep 1
    done
    printf '%s\n' "$$" > "$lock.d/pid" || exit 1
    # The lock is let go when the save ends, however it ends.
    trap "rm -f -- '$lock.d/pid' 2>/dev/null; rmdir -- '$lock.d' 2>/dev/null" 0
  fi
  if [ -e "$orig" ]; then
    # It was there when it was read: it must be the same now, byte for byte.
    if [ -d "$dst" ]; then cleanup; exit 17; fi
    # The copy keeps the mode and the owner of the file. When they cannot be kept, the save is
    # not made: the file stays as it is, with the mode and the owner it had.
    if ! cp -p -- "$dst" "$stage" 2>/dev/null; then
      cleanup
      echo "The mode and the owner of the file could not be kept" >&2
      exit 1
    fi
    cmp -s -- "$stage" "$orig" || { rm -f "$stage"; exit 17; }
    # The text is the same as what is there: nothing to write, and the file keeps its time.
    if cmp -s -- "$stage" "$new"; then cleanup; exit 0; fi
    cat -- "$new" > "$stage" || { cleanup; exit 1; }
    # The file must still be what it was: a change that landed while the text was written
    # would be lost by the rename, so it is looked for again, right before it.
    if ! cmp -s -- "$dst" "$orig"; then rm -f "$stage"; exit 17; fi
    # The name must be the file's own: a folder that took it would take the file inside it.
    if [ -d "$dst" ]; then cleanup; exit 17; fi
    mv -- "$stage" "$dst" || { cleanup; exit 1; }
    if [ -d "$dst" ]; then
      # A folder took the name in between: the text went inside it. It comes out again, under a
      # name of its own next to the folder, so that no text is lost and nothing is left inside.
      out=$d/$b.saved
      if [ -e "$out" ] || [ -L "$out" ]; then out=$d/$b.saved-$2; fi
      if mv -- "$dst/$stage_name" "$out" 2>/dev/null; then
        cleanup
        echo "The file is now at $out" >&2
      else
        cleanup
        echo "The file is now at $dst/$stage_name" >&2
      fi
      exit 19
    fi
  else
    # It was not there when it was read: it must not be there now.
    if [ -e "$dst" ] || [ -L "$dst" ]; then exit 17; fi
    cp -- "$new" "$stage" || { cleanup; exit 1; }
    # The name is claimed with a link, which fails when the name is taken.
    if ! ln -- "$stage" "$dst" 2>/dev/null; then
      rm -f "$stage"
      exit 17
    fi
    if [ -d "$dst" ]; then
      # A folder took the name: the link went inside it. It comes out again, under a name of
      # its own next to the folder, so that no text is lost and nothing is left inside.
      out=$d/$b.saved
      if [ -e "$out" ] || [ -L "$out" ]; then out=$d/$b.saved-$2; fi
      if mv -- "$dst/$stage_name" "$out" 2>/dev/null; then
        cleanup
        echo "The file is now at $out" >&2
      else
        cleanup
        echo "The file is now at $dst/$stage_name" >&2
      fi
      exit 19
    fi
  fi
  cleanup
  exit 0 ;;
drop)
  dst=$2
  if [ -L "$dst" ]; then dst=$(resolve "$dst") || dst=$2; fi
  paths "$dst" "$3"
  cleanup ;;
esac`;

// UTF-16 units a piece: at most three bytes each, so under the limit of one argument.
const PIECE = 30000;
const TIMEOUT = 60000;

const run = (on, ...args) => exec("sh", ["-c", SCRIPT, "sh", ...args], { on, timeout: TIMEOUT });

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

// The files of a save are removed, whatever went wrong: they are beside the file, and hidden.
const drop = async (on, path, id) => { try { await run(on, "drop", path, id); } catch { } };

// Writes `text` to `path` on the machine `on`, if the file there is still `expected` (its
// text; null: there must be no file). Throws Stale when it is not, an Error when it can't.
export async function write(path, on, text, expected) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const seen = await run(on, "look", path, id);
  if (seen.code !== 0) throw new Error(seen.stderr.trim() || "The file can't be read");
  const br = seen.stdout.indexOf("\n");
  const head = (br < 0 ? seen.stdout : seen.stdout.slice(0, br)).trim();
  const body = br < 0 ? "" : seen.stdout.slice(br + 1);
  const at = head.indexOf(" ");
  const kind = at < 0 ? head : head.slice(0, at);
  // Where the text goes: the file, or the file it is a link to.
  const target = at < 0 ? path : head.slice(at + 1);
  // The file is not what was expected: it is stale, and nothing of this save is left behind.
  if (kind === "absent" ? expected !== null : expected === null || body !== expected) {
    await drop(on, target, id);
    throw new Stale();
  }
  const parts = pieces(text);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    let r;
    try { r = await run(on, last ? "done" : "part", target, id, parts[i], i === 0 ? "1" : "0"); }
    catch (e) { await drop(on, target, id); throw e; }
    if (r.code === 17) { await drop(on, target, id); throw new Stale(); }
    if (r.code !== 0) { await drop(on, target, id); throw new Error(r.stderr.trim() || "The file can't be written"); }
  }
}
