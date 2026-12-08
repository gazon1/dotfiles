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
dir_id=$(stat -c '%d:%i' -- "$dir" 2>/dev/null || stat -f '%d:%i' -- "$dir" 2>/dev/null || echo '')
common_id=$(stat -c '%d:%i' -- "$common" 2>/dev/null || stat -f '%d:%i' -- "$common" 2>/dev/null || echo '')
printf '%s\n' "$top" "$dir" "$common" "$dir_id" "$common_id"
for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
  if [ -e "$dir/$f" ]; then echo "$f"; fi
done`;
const UNDER_WAY = { "rebase-merge": "Rebase", "rebase-apply": "Rebase", MERGE_HEAD: "Merge", CHERRY_PICK_HEAD: "Cherry-pick", REVERT_HEAD: "Revert", BISECT_LOG: "Bisect" };

// Verify identity and (optionally) operation state, then exec the mutation in the same shell
// process on the selected target. All values are argv (never interpolated into shell source).
// This removes the JS-level TOCTOU between a separate guard() probe and a separate write exec().
// Residual window (not adversarially atomic): a filesystem/git-level race remains inside this
// one script/process after verification and before/during the mutation exec (no JS round-trip).
const GUARDED = `
export LC_ALL=C
unset CDPATH
expect_root=$1; expect_dir=$2; expect_common=$3; expect_dir_id=$4; expect_common_id=$5; check_op=$6
shift 6
top=$(git -C "$expect_root" rev-parse --show-toplevel) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
cd -P "$expect_root" 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
dir=$(git rev-parse --absolute-git-dir) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
common=$(git rev-parse --git-common-dir) 2>/dev/null || { echo "This is no longer the same Git checkout" >&2; exit 90; }
common=$(cd -P "$common" 2>/dev/null && pwd -P) || { echo "This is no longer the same Git checkout" >&2; exit 90; }
dir_id=$(stat -c '%d:%i' -- "$dir" 2>/dev/null || stat -f '%d:%i' -- "$dir" 2>/dev/null || echo '')
common_id=$(stat -c '%d:%i' -- "$common" 2>/dev/null || stat -f '%d:%i' -- "$common" 2>/dev/null || echo '')
if [ "$top" != "$expect_root" ] || [ "$dir" != "$expect_dir" ] || [ "$common" != "$expect_common" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
if [ -z "$dir_id" ] || [ -z "$common_id" ] || [ -z "$expect_dir_id" ] || [ -z "$expect_common_id" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
if [ "$dir_id" != "$expect_dir_id" ] || [ "$common_id" != "$expect_common_id" ]; then
  echo "This is no longer the same Git checkout" >&2; exit 90
fi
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

// Run a mutation on the selected target only after identity (and optionally op-state) is verified
// inside the same sh exec. The command runs in the verified checkout cwd on that same target.
export async function guarded(root, on, expect, checkOperation, command, args, opts = {}) {
  const id = expect?.identity;
  if (!id || id.root !== root || (id.on ?? null) !== (on ?? null) || !id.dir || !id.common || !id.dirId || !id.commonId) {
    return { code: 90, stdout: "", stderr: "This is no longer the same Git checkout" };
  }
  return await exec("sh", ["-c", GUARDED, "git-guarded", id.root, id.dir, id.common, id.dirId, id.commonId, checkOperation ? "1" : "0", command, ...args], { on, ...opts });
}
