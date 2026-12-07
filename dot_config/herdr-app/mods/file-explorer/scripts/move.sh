#!/bin/sh
# Move a file or a folder: never onto something else.
#
#   $1  the file or the folder to move
#   $2  where it goes
#   $3  "case" when only the case of the name changes
#
# 17  the name is taken
# 18  the file is gone
# 19  it could not be moved
#
# The name is claimed, not checked: a link fails when the name is taken, so a name that
# appears between the check and the move is not overwritten. The check is only there for the
# message. Only a change of case ($3) may find its target there, and only as the same file
# ('-ef'), which is what it finds where names ignore case: that one is moved aside and linked
# to its own name, so the name is claimed there too.
#
# A folder, or a move to another disk, cannot be linked: it is moved aside under a name of its
# own, and that name is claimed with 'mv -n', which does not overwrite either. What was moved
# is checked at the end, not the exit code: the file must be there and the source must be gone.
# A folder that takes the name in between takes the file with it, under the name of its own: it
# comes out again and goes back where it came from, so a file is never left inside the folder
# that took its name. Where names ignore case, the old name and the new one are the same name,
# and a folder that takes it takes both: the file then comes out of it into a folder of its own
# and says where it is.

src=$1
dst=$2
mode=$3
name=${src##*/}

if [ -e "$dst" ] || [ -L "$dst" ]; then
  if ! { [ "$mode" = case ] && [ "$src" -ef "$dst" ]; }; then exit 17; fi
fi
[ -e "$src" ] || [ -L "$src" ] || exit 18

# The number of a file: what ends up under the new name must be the file that was moved.
num() { i=$(ls -di -- "$1" 2>/dev/null); i=${i%% *}; printf %s "$i"; }
ino=$(num "$src")

# Is this file the one that was moved?
ours() { [ -n "$ino" ] && [ "$ino" = "$(num "$1")" ]; }

# A link that claims a name goes inside a folder that took the name: it comes out again.
take() { if ours "$1"; then rm -f -- "$1"; fi; }

# A file that is inside a folder that took the name comes out of it, where it is told.
get() { if ours "$1"; then mv -n -- "$1" "$2" 2>/dev/null; fi; }

# The file goes back to the name it came from, if that name is free and is not a folder: a file
# moved onto a folder goes inside it, and that is not a rollback. What is left of the file, and
# where it is, is told: 'left' is where the file is when it could not be put back.
back() {
  from=$1
  to=$2
  b=${from##*/}
  left=$from
  [ -e "$from" ] || [ -L "$from" ] || return 0
  if [ ! -d "$to" ]; then
    # The move is checked, and not taken for granted: 'mv -n' moves nothing when the name is
    # taken, and says nothing about it.
    if mv -n -- "$from" "$to" 2>/dev/null && [ ! -e "$from" ] && [ ! -L "$from" ] && ours "$to"; then
      return 0
    fi
  fi
  # A folder took the name: the file is inside it, under the name of its own. It comes out.
  if [ -e "$to/$b" ] && ours "$to/$b"; then
    if mv -n -- "$to/$b" "$from" 2>/dev/null && [ ! -e "$to/$b" ] && [ ! -L "$to/$b" ]; then
      left=$from
    else
      left=$to/$b
    fi
  fi
  return 1
}

# Only a change of case may find its target where it is: where names ignore case, the old
# name and the new one are the same name, and it is the same file ('-ef'). It is moved aside
# and linked to its own name, so that the name is claimed there too.
if [ "$mode" = case ] && [ "$src" -ef "$dst" ]; then
  dir=${dst%/*}
  [ "$dir" = "$dst" ] && dir=.
  side=$(mktemp -d "$dir/.herdr-move-XXXXXX") || exit 19
  held=$side/held
  mv -- "$src" "$held" || { rm -rf -- "$side"; exit 19; }
  ino=$(num "$held")
  if ln -- "$held" "$dst" 2>/dev/null && ours "$dst"; then
    rm -rf -- "$side"
  elif mv -n -- "$held" "$dst" 2>/dev/null && [ ! -e "$held" ] && [ ! -L "$held" ] && ours "$dst"; then
    rm -rf -- "$side"
  else
    # The name was taken in between. The file goes back where it came from, if that name is
    # free; a folder that took the name does not keep it: the file comes out of it.
    if [ ! -e "$held" ]; then get "$dst/held" "$held"; fi
    if [ -e "$held" ]; then take "$dst/held"; fi
    # The file goes back where it came from, if that name is free and is not a folder.
    if back "$held" "$src"; then rm -rf -- "$side"; exit 17; fi
    case $left in "$side"/*) ;; *) rm -rf -- "$side" ;; esac
    echo "The file is now at $left" >&2; exit 19
  fi
  [ -e "$dst" ] || [ -L "$dst" ] || exit 19
  exit 0
fi

if ln -- "$src" "$dst" 2>/dev/null; then
  # A file is claimed with a link: the link fails when the name is taken, so a name that
  # appears between the check and the move is not overwritten.
  if ours "$dst"; then
    rm -- "$src" || { rm -f -- "$dst"; exit 19; }
  else
    # A folder took the name: the link went inside it. It comes out, and the name is not ours.
    if [ -d "$dst" ]; then take "$dst/$name"; else take "$dst"; fi
    exit 17
  fi
else
  # A folder cannot be linked, and a move to another disk cannot: the file is moved aside
  # under a name of its own, and that name is claimed with 'mv -n', which does not overwrite
  # either. A folder that takes the name in between takes the file with it, under the name of
  # its own: it comes out again and goes back where it came from, so the file is never left
  # inside the folder that took the name.
  dir=${dst%/*}; [ "$dir" = "$dst" ] && dir=.
  side=$(mktemp -d "$dir/.herdr-move-XXXXXX") || exit 19
  tag=${side##*.herdr-move-}
  hname=herdr-move-$tag
  held=$side/$hname
  mv -- "$src" "$held" || { rm -rf -- "$side"; exit 19; }
  if [ -e "$held/$name" ] && ours "$held/$name"; then
    # A folder took the name of its own: the file is inside it. It comes out, or it says
    # where it is.
    if back "$held/$name" "$src"; then rm -rf -- "$side"; exit 19; fi
    echo "The file is now at $left" >&2
    exit 19
  fi
  mv -n -- "$held" "$dst" 2>/dev/null
  if [ -e "$dst/$hname" ] || [ -L "$dst/$hname" ]; then
    # A folder took the name: the file is inside it, under the name of its own. It comes out.
    mv -n -- "$dst/$hname" "$held" 2>/dev/null
  fi
  if [ -e "$held" ] || [ -L "$held" ]; then
    # The name was taken in between: the file goes back where it came from, if that name is
    # free and is not a folder: a file moved onto a folder goes inside it, and that is not a
    # rollback. What is left of the file, and where it is, is told.
    if [ -e "$dst" ] || [ -L "$dst" ]; then why=17; else why=19; fi
    if back "$held" "$src"; then rm -rf -- "$side"; exit $why; fi
    case $left in "$side"/*) ;; *) rm -rf -- "$side" ;; esac
    echo "The file is now at $left" >&2
    exit 19
  fi
  rm -rf -- "$side"
fi
[ -e "$dst" ] || [ -L "$dst" ] || exit 19
exit 0
