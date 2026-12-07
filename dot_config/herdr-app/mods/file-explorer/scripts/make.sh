#!/bin/sh
# A new, empty file at $1, or a folder ($3 = dir), in the folder $2.
#
# 17  the name is taken
# 20  the folder the file goes into is gone
#
# Never onto something else: the check is for the message, and 'mkdir' and the no-clobber
# create are what hold if a name is taken in between.

if [ -e "$1" ] || [ -L "$1" ]; then exit 17; fi
[ -d "$2" ] || exit 20
if [ "$3" = dir ]; then
  mkdir -- "$1"
else
  ( set -C; : > "$1" )
fi
