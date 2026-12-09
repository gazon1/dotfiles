#!/bin/sh
# The ripgrep search: what the Search panel runs for one search.
#
#   $1  the most matches to keep
#   $2  the most bytes the answer may be
#   $3  the search token: the name of the folder the search makes
#   $4  the awk program that keeps the match records and the summary
#   the rest: ripgrep arguments (search.js)
#
# 127: there is no ripgrep.
# 1: the search was cut short (it had nowhere to write).
# Any other number: it failed.
umask 077; command -v rg >/dev/null 2>&1 || exit 127; n=$1; c=$2; t=$3; p=$4; shift 4; d=$(mktemp -d "${TMPDIR:-/tmp}/herdr-project-search.$t.XXXXXX") || exit 1; f=$d/pid; s=$d/status; x=$d/cancel; setsid --wait sh -c 'pid=$1; s=$2; x=$3; n=$4; p=$5; c=$6; shift 6; echo $$ > "$pid" || exit 0; [ -e "$x" ] && exit 0; { rg "$@"; echo $? > "$s"; } | LC_ALL=C awk -v n="$n" "$p" | head -c "$c"' sh "$f" "$s" "$x" "$n" "$p" "$c" "$@" & child=$!; wait "$child"; code=$(cat "$s" 2>/dev/null); rm -rf -- "$d"; case "$code" in ""|0|1|141) exit 0;; *) exit "$code";; esac
