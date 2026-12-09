#!/bin/sh
# Ends the search whose token is $1: the whole group it runs in -- ripgrep,
# the awk and the head, and whatever they started.
#
#   $1  the search token
#
# It always exits with 0.
t=$1; d=; i=0; while [ $i -lt 25 ]; do for c in "${TMPDIR:-/tmp}"/herdr-project-search."$t".*; do if [ -d "$c" ] && [ ! -L "$c" ]; then d=$c; break; fi; done; [ -n "$d" ] && break; sleep 0.02; i=$((i + 1)); done; [ -n "$d" ] || exit 0; [ "$(stat -c '%u' -- "$d" 2>/dev/null)" = "$(id -u)" ] || exit 0; : > "$d/cancel" 2>/dev/null || exit 0; p=; i=0; while [ $i -lt 50 ]; do p=$(cat "$d/pid" 2>/dev/null); [ -n "$p" ] && break; sleep 0.02; i=$((i + 1)); done; if [ -n "$p" ]; then kill -TERM -"$p" 2>/dev/null; i=0; while [ $i -lt 50 ] && kill -0 -"$p" 2>/dev/null; do sleep 0.02; i=$((i + 1)); done; kill -KILL -"$p" 2>/dev/null; kill -0 -"$p" 2>/dev/null || rm -rf -- "$d"; fi; exit 0
