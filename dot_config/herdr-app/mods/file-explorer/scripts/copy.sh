#!/bin/sh
# A copy of a file or a folder, under a name of its own: never onto something else.
#
#   $1  the file or the folder to copy
#   $2  the folder the copy goes into
#   $3  the name of the copy, without the extension
#   $4  the extension
#   $5  the first number to try: 0 is the name itself, 1 is " copy", 2 is " copy 2"...
#
# The name used is printed.
#
# 17  the name is taken, and there is no other name to try
# 18  the file to copy is gone
# 19  no free name could be made, or the copy could not be made
# 20  the folder the copy goes into is gone
# 21  the copy itself failed
# 22  a folder cannot be copied into itself
#
# The copy is made in a folder of our own, beside the destination, and only then takes the
# name: a file takes it with a link, a folder with a move that does not overwrite. A name that
# appears in between is therefore not overwritten, and nothing of the copy is left inside the
# folder that took the name. What is cleaned up is the folder of the copy, which is ours
# alone: nothing else is ever removed.

src=$1
dir=$2
stem=$3
ext=$4
try=$5

[ -e "$src" ] || [ -L "$src" ] || exit 18
[ -d "$dir" ] || exit 20

# A folder is never copied into itself, wherever links make that happen.
if [ -d "$src" ] && [ ! -L "$src" ]; then
  a=$(cd "$src" && pwd -P) || exit 21
  b=$(cd "$dir" && pwd -P) || exit 21
  case "$b/" in
    "$a"/*) exit 22 ;;
  esac
fi

# Nothing of the copy is for another account to read.
umask 077
side=$(mktemp -d "$dir/.herdr-copy-XXXXXX") || exit 19

# The number of a file: what ends up under the new name must be the copy that was made.
num() { i=$(ls -di -- "$1" 2>/dev/null); i=${i%% *}; printf %s "$i"; }
ours() { [ -n "$ino" ] && [ "$ino" = "$(num "$1")" ]; }

# The copy itself: made here, where nobody else can write in it.
if [ -d "$src" ] && [ ! -L "$src" ]; then
  cp -pPR "$src/." "$side/copy" || { rm -rf -- "$side"; exit 21; }
else
  cp -pPR "$src" "$side/copy" || { rm -rf -- "$side"; exit 21; }
fi
ino=$(num "$side/copy")

while :; do
  case $try in
    0) name=$stem$ext ;;
    1) name="$stem copy$ext" ;;
    *) name="$stem copy $try$ext" ;;
  esac
  t=$dir/$name

  if [ -d "$src" ] && [ ! -L "$src" ]; then
    # A folder cannot be linked: the name is claimed with a move that does not overwrite.
    mv -n -- "$side/copy" "$t" 2>/dev/null
    if [ -e "$side/copy" ]; then
      # The name was taken by a file: the copy is still ours, and the name is not.
      :
    elif [ -e "$t/copy" ]; then
      # A folder took the name and took the copy with it. The copy comes out again, and the
      # name is not ours.
      if ours "$t/copy"; then
        mv -n -- "$t/copy" "$side/copy" 2>/dev/null
      else
        rm -rf -- "$side"; exit 19
      fi
    else
      # The copy is under the new name, and it is ours.
      rm -rf -- "$side"
      printf %s "$name"
      exit 0
    fi
  else
    # A file is claimed with a link: the link fails when the name is taken, so a name that
    # appears between the copy and the claim is not overwritten.
    if ln -- "$side/copy" "$t" 2>/dev/null; then
      if ours "$t"; then
        rm -f -- "$side/copy"
        rm -rf -- "$side"
        printf %s "$name"
        exit 0
      fi
      # A folder took the name: the link went inside it. It comes out again, and the name is
      # not ours.
      if [ -d "$t" ] && ours "$t/copy"; then rm -f -- "$t/copy"; fi
    fi
  fi

  [ -e "$t" ] || [ -L "$t" ] || { rm -rf -- "$side"; exit 19; }
  [ "$try" = 0 ] && { rm -rf -- "$side"; exit 17; }
  try=$((try + 1))
  [ "$try" -gt 999 ] && { rm -rf -- "$side"; exit 19; }
done
