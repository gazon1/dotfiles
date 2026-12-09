// This file is in two mods, mods/git-panel-gpt and mods/git-diff: a mod's files are its own, so
// the guard is kept in both rather than imported across the mods.
// docs/tests/git-guard-parity.test.mjs fails when the two copies drift apart.
// Check the checkout and any refs a write was based on.
import { exec } from "herdr";

// Start the shell on the target machine even when the checkout has disappeared.
// Git's C-locale discovery error distinguishes a missing folder from a denied chdir.
const PROBE = `
export LC_ALL=C
unset CDPATH
top=$(git -C "$1" rev-parse --show-toplevel) || exit 3
cd -P "$1" || exit 1
dir=$(git rev-parse --absolute-git-dir) || exit 1
common=$(git rev-parse --git-common-dir) || exit 1
common=$(cd -P "$common" && pwd -P) || exit 1
# The birth time of a directory, with the precision the filesystem gives it. Whole seconds
# alone are not enough: a checkout that is replaced at the same path can reuse the inode of
# the directory it replaces within the same second, and then the identity of the two
# directories is equal. The sub-second part (%w) tells them apart. On a filesystem without
# a birth time the seconds (%W) are all there is, and the inode carries the rest.
stat_birth() {
  sec=$(stat -c '%W' -- "$1" 2>/dev/null || stat -f '%B' -- "$1" 2>/dev/null || echo '')
  ns=$(stat -c '%w' -- "$1" 2>/dev/null | cut -d' ' -f2 | sed 's/.*\\.//')
  case "$ns" in
    ''|*[!0-9]*) ns='' ;;
  esac
  printf '%s' "$sec"
  if [ -n "$ns" ]; then printf '.%s' "$ns"; fi
}
# Filesystem identity: dev:ino plus birth time (when available) for the git dirs, plus the
# common gitdir's stable objects/refs dir identities (stable across normal git operations).
# This detects same-path replacement even when dir inode is reused and ctime collides (CI).
# Do NOT use directory ctime (%z/%Z) — it changes on normal git operations.
dir_core=$(stat -c '%d:%i' -- "$dir" 2>/dev/null || stat -f '%d:%i' -- "$dir" 2>/dev/null || echo '')
dir_birth=$(stat_birth "$dir")
common_core=$(stat -c '%d:%i' -- "$common" 2>/dev/null || stat -f '%d:%i' -- "$common" 2>/dev/null || echo '')
common_birth=$(stat_birth "$common")
obj_stat=$(stat -c '%d:%i' -- "$common/objects" 2>/dev/null || stat -f '%d:%i' -- "$common/objects" 2>/dev/null || echo '')
refs_stat=$(stat -c '%d:%i' -- "$common/refs" 2>/dev/null || stat -f '%d:%i' -- "$common/refs" 2>/dev/null || echo '')
if [ -z "$dir_core" ] || [ -z "$common_core" ] || [ -z "$obj_stat" ] || [ -z "$refs_stat" ]; then
  dir_id=''
  common_id=''
else
  dir_id="$dir_core:$dir_birth"
  common_id="$common_core:$common_birth|$obj_stat|$refs_stat"
fi
printf '%s\n' "$top" "$dir" "$common" "$dir_id" "$common_id"
for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  if [ -e "$dir/$f" ]; then echo "$f"; fi
done`;
const UNDER_WAY = { "rebase-merge": "Rebase", "rebase-apply": "Rebase", MERGE_HEAD: "Merge", CHERRY_PICK_HEAD: "Cherry-pick", REVERT_HEAD: "Revert", BISECT_LOG: "Bisect" };

// Verify identity, branch/refs, and (optionally) operation state, then exec the mutation in the
// same shell process on the selected target. All values are argv (never interpolated into shell
// source). This removes the JS-level TOCTOU between a separate guard() probe and a separate write.
// Boundary (not adversarially atomic): this protects against stale UI requests, checkout
// replacement, and changes observed before the final in-script verification. A filesystem/git-level
// race can still occur inside this one shell process after the last check and before/during the
// mutation exec (no JS round-trip), so this is not absolute atomicity against concurrent external
// Git commands. For ref-only operations a compare-and-swap (e.g. git update-ref) can be considered
// case by case, but it must not mechanically replace commands with their own semantics such as
// git branch -d, stash pop, etc.
const GUARDED = `
export LC_ALL=C
unset CDPATH
expect_root=$1; expect_dir=$2; expect_common=$3; expect_dir_id=$4; expect_common_id=$5; check_op=$6; check_branch=$7; expect_detached=$8; expect_branch=$9
shift 9
ref_count=\${1:-0}
shift 1
top=$(git -C "$expect_root" rev-parse --show-toplevel) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
cd -P "$expect_root" 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
dir=$(git rev-parse --absolute-git-dir) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
common=$(git rev-parse --git-common-dir) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
common=$(cd -P "$common" 2>/dev/null && pwd -P) || { echo "This is no longer the same Git checkout" >&2; exit 90; }
# The birth time of a directory, with the precision the filesystem gives it. Whole seconds
# alone are not enough: a checkout that is replaced at the same path can reuse the inode of
# the directory it replaces within the same second, and then the identity of the two
# directories is equal. The sub-second part (%w) tells them apart. On a filesystem without
# a birth time the seconds (%W) are all there is, and the inode carries the rest.
stat_birth() {
  sec=$(stat -c '%W' -- "$1" 2>/dev/null || stat -f '%B' -- "$1" 2>/dev/null || echo '')
  ns=$(stat -c '%w' -- "$1" 2>/dev/null | cut -d' ' -f2 | sed 's/.*\\.//')
  case "$ns" in
    ''|*[!0-9]*) ns='' ;;
  esac
  printf '%s' "$sec"
  if [ -n "$ns" ]; then printf '.%s' "$ns"; fi
}
# Filesystem identity: dev:ino plus birth time (when available) for the git dirs, plus the
# common gitdir's stable objects/refs dir identities (stable across normal git operations).
# This detects same-path replacement even when dir inode is reused and ctime collides (CI).
# Do NOT use directory ctime (%z/%Z) — it changes on normal git operations.
dir_core=$(stat -c '%d:%i' -- "$dir" 2>/dev/null || stat -f '%d:%i' -- "$dir" 2>/dev/null || echo '')
dir_birth=$(stat_birth "$dir")
common_core=$(stat -c '%d:%i' -- "$common" 2>/dev/null || stat -f '%d:%i' -- "$common" 2>/dev/null || echo '')
common_birth=$(stat_birth "$common")
obj_stat=$(stat -c '%d:%i' -- "$common/objects" 2>/dev/null || stat -f '%d:%i' -- "$common/objects" 2>/dev/null || echo '')
refs_stat=$(stat -c '%d:%i' -- "$common/refs" 2>/dev/null || stat -f '%d:%i' -- "$common/refs" 2>/dev/null || echo '')
if [ -z "$dir_core" ] || [ -z "$common_core" ] || [ -z "$obj_stat" ] || [ -z "$refs_stat" ]; then
  dir_id=''
  common_id=''
else
  dir_id="$dir_core:$dir_birth"
  common_id="$common_core:$common_birth|$obj_stat|$refs_stat"
fi
if [ "$top" != "$expect_root" ] || [ "$dir" != "$expect_dir" ] || [ "$common" != "$expect_common" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
if [ -z "$dir_id" ] || [ -z "$common_id" ] || [ -z "$expect_dir_id" ] || [ -z "$expect_common_id" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
if [ "$dir_id" != "$expect_dir_id" ] || [ "$common_id" != "$expect_common_id" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
if [ "$check_branch" = "1" ]; then
  head=$(git symbolic-ref -q HEAD 2>/dev/null)
  head_code=$?
  if [ $head_code -eq 0 ]; then
    branch=\${head#refs/heads/}
  elif [ $head_code -eq 1 ]; then
    branch=""
  else
    echo "This is no longer the same Git checkout" >&2; exit 90
  fi
  if [ "$expect_detached" = "1" ]; then
    if [ $head_code -eq 0 ]; then
      echo "The branch changed (now \${branch:-no branch}): nothing was done" >&2; exit 90
    fi
  else
    if [ "$branch" != "$expect_branch" ]; then
      if [ $head_code -eq 0 ]; then
        echo "The branch changed (now \${branch:-no branch}): nothing was done" >&2; exit 90
      else
        echo "The branch changed (now no branch): nothing was done" >&2; exit 90
      fi
    fi
  fi
fi
i=0
while [ "$i" -lt "$ref_count" ]; do
  ref_name=$1; ref_sha=$2; shift 2
  now=$(git rev-parse -q --verify "$ref_name" 2>/dev/null)
  now_code=$?
  if [ $now_code -eq 0 ]; then
    found=$now
  else
    found=""
  fi
  if [ "$found" != "$ref_sha" ]; then
    echo "$ref_name is not what it was a moment ago: nothing was done" >&2; exit 90
  fi
  i=$((i+1))
done
if [ "$check_op" = "1" ]; then
  for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
    if [ -e "$dir/$f" ]; then
      case "$f" in
        rebase-merge|rebase-apply) echo "Rebase in progress: finish or abort it in a terminal first" >&2 ;;
        MERGE_HEAD) echo "Merge in progress: finish or abort it in a terminal first" >&2 ;;
        CHERRY_PICK_HEAD) echo "Cherry-pick in progress: finish or abort it in a terminal first" >&2 ;;
        REVERT_HEAD) echo "Revert in progress: finish or abort it in a terminal first" >&2 ;;
        BISECT_LOG) echo "Bisect in progress: finish or abort it in a terminal first" >&2 ;;
      esac
      exit 91
    fi
  done
fi
if [ "\${1:-}" = "--" ]; then shift; fi
exec "$@"`;

export async function probe(cwd, on) {
  if (!cwd) return null;
  const r = await exec("sh", ["-c", PROBE, "git-probe", cwd], { on });
  if (r.code !== 0) {
    const message = r.stderr.trim();
    if (r.code === 3 && (
      message === `fatal: cannot change to '${cwd}': No such file or directory` ||
      message === `fatal: cannot change to '${cwd}': Not a directory` ||
      /^fatal: not a git repository(?: \(|:|$)/.test(message) ||
      message === "fatal: this operation must be run in a work tree"
    )) return null;
    throw new Error(message || "Could not read the Git checkout");
  }
  const [root, dir, common, dirId, commonId, ...rest] = r.stdout.split("\n");
  if (!root) return null;
  return { root, dir, common, dirId: dirId || null, commonId: commonId || null, state: UNDER_WAY[rest.find((line) => UNDER_WAY[line])] ?? null };
}

export async function guard(root, on, git, expect, checkOperation = true) {
  const id = expect?.identity;
  if (!id || id.root !== root || (id.on ?? null) !== (on ?? null) || !id.dir || !id.common || !id.dirId || !id.commonId) return "This is no longer the same Git checkout";
  let at;
  try { at = await probe(root, on); } catch { return "This is no longer the same Git checkout"; }
  if (!at || at.root !== root) return "This is no longer the same Git checkout";
  if (at.dir !== id.dir || at.common !== id.common) return "This is no longer the same Git checkout";
  // Filesystem identity is mandatory: a same-path replacement keeps paths but not inode identity,
  // and missing/unreadable identity must fail closed rather than weaken the check.
  if (!at.dirId || !at.commonId) return "This is no longer the same Git checkout";
  if (at.dirId !== id.dirId || at.commonId !== id.commonId) return "This is no longer the same Git checkout";
  if (checkOperation && at.state) return `${at.state} in progress: finish or abort it in a terminal first`;
  if ("branch" in expect) {
    // --short can say "heads/main" when a tag is called main too.
    const head = await git(["symbolic-ref", "-q", "HEAD"]);
    // Exit 1 means detached HEAD; other nonzero means the branch state could not be verified.
    if (head.code !== 0 && head.code !== 1) return "This is no longer the same Git checkout";
    const branch = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : null;
    if (branch !== (expect.branch ?? null)) return `The branch changed (now ${branch ?? "no branch"}): nothing was done`;
  }
  for (const [name, sha] of expect.refs ?? []) {
    const now = await git(["rev-parse", "-q", "--verify", name]);
    const found = now.code === 0 ? now.stdout.trim() : null;
    if (found !== sha) return `${name} is not what it was a moment ago: nothing was done`;
  }
  return null;
}

// Run a mutation on the selected target only after identity, branch/refs expectations, and
// (optionally) op-state are verified inside the same sh exec. The command runs in the verified
// checkout cwd on that same target. guard() remains a UX pre-check; this is the write boundary.
export async function guarded(root, on, expect, checkOperation, command, args, opts = {}) {
  const id = expect?.identity;
  if (!id || id.root !== root || (id.on ?? null) !== (on ?? null) || !id.dir || !id.common || !id.dirId || !id.commonId) {
    return { code: 90, stdout: "", stderr: "This is no longer the same Git checkout" };
  }
  const hasBranch = expect && Object.prototype.hasOwnProperty.call(expect, "branch");
  const expectDetached = hasBranch && (expect.branch ?? null) === null;
  const expectBranch = hasBranch && !expectDetached ? String(expect.branch) : "";
  const refs = Array.isArray(expect?.refs) ? expect.refs : [];
  const refArgs = [];
  for (const pair of refs) {
    const name = Array.isArray(pair) ? String(pair[0] ?? "") : "";
    const sha = Array.isArray(pair) ? (pair[1] == null ? "" : String(pair[1])) : "";
    refArgs.push(name, sha);
  }
  return await exec("sh", [
    "-c", GUARDED, "git-guarded",
    id.root, id.dir, id.common, id.dirId, id.commonId,
    checkOperation ? "1" : "0",
    hasBranch ? "1" : "0",
    expectDetached ? "1" : "0",
    expectBranch,
    String(refs.length),
    ...refArgs,
    "--",
    command, ...args,
  ], { on, ...opts });
}
