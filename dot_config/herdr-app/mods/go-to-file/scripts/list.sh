#!/bin/sh
# Lists the files of the project the folder the script runs in is in: those
# that match every one of the patterns, all of them with none.
#
#   $1  the most lines to keep
#   $2  the most bytes the answer may be
#   the rest: patterns, each of which a path must match
#
# 127: there is no ripgrep.
# Any other number: it failed.
command -v rg >/dev/null 2>&1 || exit 127
n=$1; c=$2; shift 2
if top=$(git rev-parse --show-toplevel 2>/dev/null); then pre=$(git rev-parse --show-prefix 2>/dev/null); cd "$top" || exit 1; else top=; pre=; fi
narrow() { if [ $# -eq 0 ]; then cat; else p=$1; shift; rg --null-data --null --ignore-case --no-line-number --no-filename --color never --regexp "$p" - | narrow "$@"; fi; }
st=$(mktemp "${TMPDIR:-/tmp}/herdr-go-to-file.XXXXXX") || exit 1
{ printf '%s\n%s\n' "$top" "$pre"; { rg --files --null --hidden --glob '!.git' ./; echo $? > "$st"; } | narrow "$@" | LC_ALL=C sort -z | head -z -n "$n"; printf '\n'; } | head -c "$c"
code=$(cat "$st" 2>/dev/null); rm -f "$st"
case "$code" in ""|0|1|141) exit 0;; *) exit "$code";; esac
