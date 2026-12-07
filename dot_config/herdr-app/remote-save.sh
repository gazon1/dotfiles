#!/bin/sh
# Saving a file on another machine. The file is written as a whole or not at all, and a file
# that is no longer what was read is not written over.
#
#   $1: look | part | done | drop   $2: the file   $3: the id of this save
#   $4 (part|done|drop): the folder of this save   $5 (part|done): a piece of text
#   $6 (part|done): 1 for the first piece
#
# 17: the file is not what was expected.  19: a folder took the name of the file.
#
# The new text is put in a folder of our own, next to the file, and only when it is complete
# does it take the place of the old one, in one step (a rename). The file that was read is
# kept as a copy, byte for byte, and the file is compared with that copy before the rename:
# if it is no longer what was read, the save is stale and nothing is written. That comparison
# is the whole check -- a checksum is 32 bits and says nothing about the bytes.
#
# The folder of a save is ours alone (mode 700, a name nobody else can guess), so that a copy
# of a private file is not readable by another account, even for the time the save takes.
#
# A file that is a link to another file is written through the link: the link stays a link and
# the file it points at is the one that is written. The mode, the owner and the extended
# attributes of that file (the capabilities of a program, for one) are kept; its time is the
# time of the save. Those attributes are put on the file after its text is written: writing the
# text first would take the setuid bit and the capabilities away. What
# pointed at it (a hard link) does not follow it to the new file: after the write the new file
# is a file of its own, and the other name still points at the old one.
#
# Two saves of the same file at the same time: the one that comes second finds the file
# changed and is stale. That holds for saves that follow this protocol, which take a lock on
# the file while they write. The lock is named after the file itself -- the folder it is in,
# the way it was spelled, put in one shape -- so that two spellings of one file (a link in the
# way, a '..' in the path) take one lock and cannot both write. Another program writing the
# file in the very instant of the rename is held by nothing, as it is not held by writeTextFile
# either: the file is compared with what was read again, right before the rename, so that only
# that one instant is open.
#
# The lock is in a folder of our own (mode 700, ours), so that nobody else can put a file
# there: a link in place of the lock is never opened, and never written through. There is no
# save without the lock: if it cannot be taken, the save is not made. The lock is a file that
# flock holds: the kernel lets it go when the save is cut off. flock is part of util-linux and
# is on every Linux; a machine without it cannot save a file this way, and says so.
# What this protocol promises, and what it does not:
#
#   Promised: the file is written as a whole or not at all (the text takes its place in one
#   rename); a file that is no longer what was read is not written over (the save is stale);
#   the mode, the owner and the extended attributes of the file are kept, or the save is not
#   made at all; a link stays a link and the file it points at is the one that is written; two
#   saves of this protocol at once: one is written, the other is stale; what the save makes is
#   private, and nothing of it is left beside the file when the save ends.
#
#   Not promised: this is not a compare-and-swap against every other program. A program that
#   writes the file in the very instant of the rename is held by nothing: the file is
#   compared with what was read again, right before the rename, so that window is one
#   instruction long. The lock binds the saves that follow this protocol, and nothing else.
#   Two names of one file (a hard link) take two locks, and the file they point at is not the
#   same one after the write: a save through one name is not seen by a save through the other.
#
#   When the machine goes away, the save cannot be finished: the file is not written, and what
#   the save made stays on that machine -- its own folder beside the file, private, holding a
#   copy of the file as it was read and the text of the save. It is not in the way of the next
#   save, and nothing else is ever removed by it.
# Nothing this script makes is for another account to read.
umask 077

# The folder of a path and the name in it. They are not taken with a command substitution: a
# name may end with a line break, and a command substitution would take it off.
dirpart() {
  case $1 in
    */*) pdir=${1%/*}; [ -n "$pdir" ] || pdir=/ ;;
    *) pdir=. ;;
  esac
}
basepart() {
  case $1 in
    */*) pbase=${1##*/} ;;
    *) pbase=$1 ;;
  esac
}

# The file a link points at: a link is never written over, the file it points at is. The path
# is left in 'resolved', whole: a name may end with a line break, and that is kept.
resolve() {
  p=$1
  n=0
  while [ -L "$p" ] && [ "$n" -lt 40 ]; do
    # The dot at the end keeps the line breaks the name ends with.
    t=$(readlink -n "$p" 2>/dev/null; printf .)
    t=${t%?}
    [ -n "$t" ] || return 1
    case $t in
      /*) p=$t ;;
      *) dirpart "$p"; p=$pdir/$t ;;
    esac
    n=$((n + 1))
  done
  resolved=$p
}

# The number of a file: what ends up under a name must be the file that was moved.
num() { i=$(ls -di -- "$1" 2>/dev/null); i=${i%% *}; printf %s "$i"; }

# The mode and the owner of a file: what takes the place of a file must have what it had.
own() { stat -c '%a %u %g' -- "$1" 2>/dev/null; }

# The folder of a save: ours, of this account, a folder of its own, and not a link, so that
# what is in it is only ever read by us. The name of it is one nobody else can guess.
side_ours() {
  case $side in
    */.herdr-save-*) ;;
    *) return 1 ;;
  esac
  [ -d "$side" ] && [ ! -L "$side" ] || return 1
  # The owner of the folder: a name may hold a line break, and the listing of a folder is
  # then in two lines, so the owner is asked for, not read out of a listing.
  [ "$(stat -c '%u' -- "$side" 2>/dev/null)" = "$(id -u)" ] || return 1
}

# Everything this save made is in its folder: it goes when the save ends, however it ends.
cleanup() {
  [ -n "$side" ] && rm -rf -- "$side"
  return 0
}

# A folder took the name of the file: the file is inside it. It comes out again, under a name
# of its own next to the folder, so that no text is lost and nothing is left inside. The name
# it comes out to is one that is free: a name that is taken is not overwritten, and the next
# one is tried. What the move did is checked, and not taken for granted: 'mv -n' says nothing
# when the name is taken, and the file must be where it is said to be. The folder of the save
# is only removed when the file is out of it: a file that could not be moved out is not thrown
# away with the folder.
out_of_folder() {
  src=$dst/stage
  [ -e "$src" ] || src=$side/stage
  dirpart "$dst"; dir=$pdir
  basepart "$dst"; base=$pbase.saved
  out=$dir/$base
  n=0
  while [ "$n" -lt 100 ]; do
    if [ ! -e "$out" ] && [ ! -L "$out" ]; then
      ino=$(num "$src")
      # The name is a name, not a folder: 'mv -T' does not put the file inside a folder that
      # takes the name, and 'mv -n' does not overwrite one that is taken.
      if mv -T -n -- "$src" "$out" 2>/dev/null && [ ! -e "$src" ] && [ ! -L "$src" ] && [ "$(num "$out")" = "$ino" ]; then
        cleanup
        echo "The file is now at $out" >&2
        exit 19
      fi
      # The file went inside the folder that took the name after all: it is looked for there,
      # and comes out of it under a name of its own.
      if [ ! -e "$src" ] && [ ! -L "$src" ] && [ -d "$out" ]; then
        for f in "$out"/*; do
          [ -e "$f" ] || continue
          if [ "$(num "$f")" = "$ino" ]; then src=$f; break; fi
        done
      fi
    fi
    n=$((n + 1))
    out=$dir/$base-$n
  done
  # The file could not be moved out of the folder that took its name: it stays where it is,
  # and that is said. The folder of the save is kept: the file is in it.
  echo "The file is now at $src" >&2
  exit 19
}

case "$1" in
look)
  dst=$2
  if [ -L "$dst" ]; then resolve "$dst" || exit 1; dst=$resolved; fi
  dirpart "$dst"; d=$pdir
  side=$(mktemp -d "$d/.herdr-save-XXXXXX") || exit 1
  trap 'cleanup; exit 130' INT TERM HUP
  if [ -e "$dst" ]; then
    cat -- "$dst" > "$side/orig" || { cleanup; exit 1; }
    # The file that is written is kept in the folder of the save: when the file is a link, it
    # is the file the link points at, and it is the same whatever the name holds. A name can
    # hold anything, so it is not sent as a line of text.
    printf %s "$dst" > "$side/target" || { cleanup; exit 1; }
    # The answer is cut into pieces by a byte of its own: a name may hold a line break, and a
    # line of text cannot hold a name.
    printf '%s\0present\0' "$side"
    cat -- "$side/orig"
  else
    printf '%s\0absent\0' "$side"
  fi ;;
part|done)
  dst=$2
  side=$4
  # The folder of the save is ours before anything in it is read.
  side_ours || exit 1
  # The file that is written is the one the save looked at: it is kept in the folder of the
  # save, so that a link put in place of the file in the meantime does not take the text
  # somewhere else.
  if [ -e "$side/target" ]; then
    t=$(cat -- "$side/target"; printf .)
    dst=${t%?}
  elif [ -L "$dst" ]; then
    resolve "$dst" || exit 1
    dst=$resolved
  fi
  dirpart "$dst"; d=$pdir
  # And it is in the folder of the file that is written: it is this save's folder.
  case $side in "$d"/.herdr-save-*) ;; *) exit 1 ;; esac
  trap 'cleanup; exit 130' INT TERM HUP
  # The text of the save is written in a file of our own, made for this save: it is created and
  # never opened again by anybody else, and a link in place of it is never written through.
  if [ "$6" = 1 ]; then ( set -C; : > "$side/new" ) 2>/dev/null || exit 1; fi
  printf %s "$5" >> "$side/new" || exit 1
  [ "$1" = part ] && exit 0
  # The file is held while it is written, so that two saves of it at once cannot both write.
  # The lock is a file in a folder of our own: a shared /tmp would let anybody else put a file
  # there, and a lock that is not held is no lock at all, so it is taken or the save is not made.
  lockbase=$XDG_RUNTIME_DIR
  [ -n "$lockbase" ] || lockbase=$HOME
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
  [ "$(stat -c '%u' -- "$lockdir" 2>/dev/null)" = "$(id -u)" ] || exit 1
  # The lock is named after the file, not after the way it was spelled: the folder it is in is
  # put in one shape (a '..' in it, a link in the way), and the name of the file is added to it.
  # Two spellings of one file take one lock, and cannot both write.
  case $d in /*) ;; *) d=./$d ;; esac
  real=$(cd -P "$d" 2>/dev/null && printf %s "$PWD"; printf .)
  real=${real%?}
  [ -n "$real" ] || real=$d
  basepart "$dst"
  lock=$lockdir/herdr-$(printf %s "$real/$pbase" | cksum | cut -d " " -f 1).lock
  # The lock is ours: a link in place of it is never opened, and never written through.
  if [ -L "$lock" ] || [ -L "$lock.d" ]; then exit 1; fi
  # The lock is a file that flock holds: the kernel lets it go when the save is cut off. There
  # is no lock without flock: a machine without it cannot save a file this way.
  if ! command -v flock >/dev/null 2>&1; then
    echo "flock is not on this machine: the file cannot be saved safely" >&2
    exit 1
  fi
  if [ ! -e "$lock" ]; then ( set -C; : > "$lock" ) 2>/dev/null || exit 1; fi
  exec 9>"$lock" || exit 1
  flock -x 9 || exit 1
  if [ -e "$side/orig" ]; then
    # It was there when it was read: it must be the same now, byte for byte.
    if [ -d "$dst" ]; then cleanup; exit 17; fi
    if ! cmp -s -- "$dst" "$side/orig"; then cleanup; exit 17; fi
    # The text is the same as what is there: nothing to write, and the file keeps its time.
    if cmp -s -- "$side/orig" "$side/new"; then cleanup; exit 0; fi
    # The text of the save is written in a file of our own, and only then are the attributes
    # of the file put on it: writing the text first would take the setuid bit and the
    # capabilities of the file away, and the file would be saved without what it had.
    cat -- "$side/new" > "$side/stage" || { cleanup; exit 1; }
    # The copy that takes the place of the file keeps what the file had: its mode, its owner
    # and its extended attributes (the capabilities of a program, for one). When
    # they cannot be kept, the save is not made: the file stays as it is, with what it had.
    if ! cp --attributes-only --preserve=mode,ownership,xattr -- "$dst" "$side/stage" 2>/dev/null; then
      cleanup
      echo "The mode, the owner and the attributes of the file could not be kept" >&2
      exit 1
    fi
    # And they must be there: a file that lost them does not take the place of one that has
    # them.
    if [ "$(own "$dst")" != "$(own "$side/stage")" ]; then
      cleanup
      echo "The mode, the owner and the attributes of the file could not be kept" >&2
      exit 1
    fi
    # The file must still be what it was: a change that landed while the text was written
    # would be lost by the rename, so it is looked for again, right before it.
    if ! cmp -s -- "$dst" "$side/orig"; then cleanup; exit 17; fi
    # The name must be the file's own: a folder that took it would take the file inside it.
    if [ -d "$dst" ]; then cleanup; exit 17; fi
    # The copy takes the name of the file in one step: it is in the folder of the file, so the
    # rename is in one file system and the file is never half written.
    mv -- "$side/stage" "$dst" || { cleanup; exit 1; }
    if [ -d "$dst" ]; then out_of_folder; fi
  else
    # It was not there when it was read: it must not be there now.
    if [ -e "$dst" ] || [ -L "$dst" ]; then exit 17; fi
    cp -- "$side/new" "$side/stage" || { cleanup; exit 1; }
    # The name is claimed with a link, which fails when the name is taken.
    if ! ln -- "$side/stage" "$dst" 2>/dev/null; then
      rm -f -- "$side/stage"
      exit 17
    fi
    if [ -d "$dst" ]; then out_of_folder; fi
  fi
  cleanup
  exit 0 ;;
drop)
  dst=$2
  if [ -L "$dst" ]; then
    if resolve "$dst"; then dst=$resolved; else dst=$2; fi
  fi
  dirpart "$dst"; d=$pdir
  side=$4
  if [ -n "$side" ]; then
    side_ours || exit 0
    case $side in "$d"/.herdr-save-*) ;; *) exit 0 ;; esac
    rm -rf -- "$side"
  fi ;;
esac
