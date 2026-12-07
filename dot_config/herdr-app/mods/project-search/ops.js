// What the panel runs: the search itself, a replace and its undo, and a result opened in an app.
// And how its menu and its dialog ask for something.
//
// A menu or a dialog is a short-lived copy of this mod: it is gone before a program it started
// could answer. So it leaves a request in shared state, and the panel, which stays, takes it.
// Each request carries its issuing panel, result revision, root and machine. It names a result by its file (`path`, under the folder searched) and its match (`id`):
//   { op: "open",        path, id? }      in the tab's editor
//   { op: "app",         app, root, on, path, id? }
//   { op: "dismiss",     path, id? }      out of the list, until the next search
//   { op: "replace",     path, id? }      one match, or every match listed in the file
//   { op: "replace-all" }                 every match listed

import { exec, shared, setShared, readTextFile, writeTextFile } from "herdr";
import * as search from "./search.js";
import * as remote from "./remote.js";

const KEY = "project-search.request";
// A request older than this was left by a window that closed before taking it.
const FRESH = 10000;
// How long a search may take, and the most it may say, in bytes.
const TIMEOUT = 20000, BYTES = 3000000;

export const base = (path) => path.slice(path.lastIndexOf("/") + 1);
export const parent = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

export function request(r) {
  const now = Date.now(), pending = {};
  for (const [panel, entry] of Object.entries(shared(KEY) ?? {})) {
    if (entry?.panel === panel && now - entry.at < FRESH) pending[panel] = entry;
  }
  pending[r.panel] = { ...r, at: now };
  setShared(KEY, pending);
}

export const waiting = (panel) => Boolean(shared(KEY)?.[panel]);

// An overlay's request belongs to one panel. Another panel may have its own pending action.
export function take(panel) {
  const pending = shared(KEY), request = pending?.[panel];
  if (!request) return null;
  const rest = { ...pending };
  delete rest[panel];
  setShared(KEY, Object.keys(rest).length ? rest : null);
  return Date.now() - request.at < FRESH ? request : null;
}

// ripgrep, cut short. Only what search.parse() reads is kept (KEEP): the match records, at
// most $1 of them, and the summary, which ends a whole answer. The other records were most of
// an answer, and moving them into the mod took time. Then at most $2 bytes. Taking no more
// ends ripgrep: it has nowhere to write. 127: there is no ripgrep.
// While it runs, the number of the group the search runs in and ripgrep's own answer are in a
// folder of its own: it is made with mktemp, so that it is ours alone, nobody else can put a
// file in it, and its name is not one that can be guessed. The folder is named after $3, the
// search's token, so that stop() finds the search that is to be ended, and nothing else. The awk
// program is $4. The rest of the arguments are ripgrep's own (search.js): a query or a filter is
// never part of this text.
// The search runs in a group of its own (setsid): ripgrep is not a child of the shell that
// starts it, and stopping the shell would leave it reading files. The group is ended as a
// whole, so that nothing of the search is left reading a disk that is not wanted any more.
// The number of the group is written as the first thing the search does, and the file that
// says the search is stopped is looked at right after it: a search that is stopped before it
// begins does not begin. The two go together, so that a stop cannot slip in between them.
// ripgrep's own answer is kept too: what it said about the files it could not read is not to be
// lost, and a search that failed is not to look like one that found nothing. 1: it found
// nothing, 141: it was cut short (it had nowhere to write). Any other number: it failed.
const FIND = `umask 077; command -v rg >/dev/null 2>&1 || exit 127; n=$1; c=$2; t=$3; p=$4; shift 4; d=$(mktemp -d "\${TMPDIR:-/tmp}/herdr-project-search.$t.XXXXXX") || exit 1; f=$d/pid; s=$d/status; x=$d/cancel; setsid --wait sh -c 'pid=$1; s=$2; x=$3; n=$4; p=$5; c=$6; shift 6; echo $$ > "$pid" || exit 0; [ -e "$x" ] && exit 0; { rg "$@"; echo $? > "$s"; } | LC_ALL=C awk -v n="$n" "$p" | head -c "$c"' sh "$f" "$s" "$x" "$n" "$p" "$c" "$@" & child=$!; wait "$child"; code=$(cat "$s" 2>/dev/null); rm -rf -- "$d"; case "$code" in ""|0|1|141) exit 0;; *) exit "$code";; esac`;
const KEEP = 'index($0, "{\\"type\\":\\"match\\"") == 1 { if (++k > n) exit; print; next } index($0, "\\"type\\":\\"summary\\"") { print }';
// Ends the search whose token is $1: the whole group it runs in -- ripgrep, the awk and the
// head, and whatever they started. The group is ended, not only the shell that started it:
// ripgrep is not a child of that shell, and would go on reading files. A short while is given
// to end in peace, and then the group is killed. Only a folder of our own is looked at: a
// search already over has none, and nothing happens. What is in it goes with it: nothing of
// another account is ever touched.
// The folder of the search is waited for: a search that is stopped before it has made its
// folder is still a search to be stopped. The file that says the search is stopped is made
// first, and the number of the group is looked for after it: a search that has not yet
// written its number sees the file and does not begin. The folder goes only when the group is
// gone; a search that is still there keeps it, and takes it away itself when it is over.
const STOP = `t=$1; d=; i=0; while [ $i -lt 25 ]; do for c in "\${TMPDIR:-/tmp}"/herdr-project-search."$t".*; do if [ -d "$c" ] && [ ! -L "$c" ]; then d=$c; break; fi; done; [ -n "$d" ] && break; sleep 0.02; i=$((i + 1)); done; [ -n "$d" ] || exit 0; [ "$(stat -c '%u' -- "$d" 2>/dev/null)" = "$(id -u)" ] || exit 0; : > "$d/cancel" 2>/dev/null || exit 0; p=; i=0; while [ $i -lt 50 ]; do p=$(cat "$d/pid" 2>/dev/null); [ -n "$p" ] && break; sleep 0.02; i=$((i + 1)); done; if [ -n "$p" ]; then kill -TERM -"$p" 2>/dev/null; i=0; while [ $i -lt 50 ] && kill -0 -"$p" 2>/dev/null; do sleep 0.02; i=$((i + 1)); done; kill -KILL -"$p" 2>/dev/null; kill -0 -"$p" 2>/dev/null || rm -rf -- "$d"; fi; exit 0`;

// A token naming one search, for stop(): letters and digits only. It is a name, and not a
// lock: the files of the search are made by mktemp, and only ours are looked at.
export const token = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

// Stops the search `id` (its token) on the machine `on`, if it is still running. Herdr can't
// cancel an exec, and a search of a big project can take seconds, which the next one would
// wait for. Never rejects. Without pkill there, the search runs to its end, as before.
export async function stop(id, on) {
  await exec("sh", ["-c", STOP, "project-search", id], { on, timeout: 5000 }).catch(() => null);
}

// Searches the folder `root` on the machine `on` for `o` (search.js). `id`: the search's token
// (token()), for stop(). Resolves with what search.parse() gives, or with { error }. When
// `stale()` says the answer is no longer wanted once ripgrep is done, it is not read (reading
// is most of a search's time): { stale: true }.
export async function find(root, on, o, stale, id) {
  let done;
  try { done = await exec("sh", ["-c", FIND, "project-search", String(search.MOST), String(BYTES), id, KEEP, ...search.args(o)], { cwd: root, on, timeout: TIMEOUT }); }
  catch (e) {
    const said = String(e?.message ?? e), late = /tim(ed|e) ?out/i.test(said);
    // Herdr ends only the shell: ripgrep would go on.
    if (late) await stop(id, on);
    return { error: late ? "The search took too long: narrow it with a filter" : said };
  }
  if (stale?.()) return { stale: true };
  if (done.code === 127) return { error: `ripgrep (rg) is not installed on ${on ?? "this computer"}`, missing: true };
  let found;
  try { found = search.parse(done.stdout, search.plain(o)); }
  catch (e) { return { error: `ripgrep's answer could not be read: ${e?.message ?? e}` }; }
  // What ripgrep said on its error stream: why it could not search everything it was asked to.
  const said = done.stderr.trim(), lines = said ? said.split("\n").filter(Boolean) : [];
  // A search that failed is not a search that found nothing: it says what went wrong.
  if (done.code !== 0 && !found.count) return { error: search.reason(said) || `ripgrep could not search (${done.code})`, pattern: /regex parse error|error parsing/i.test(said) };
  if (!found.count && lines.length) return { error: search.reason(said), pattern: /regex parse error|error parsing/i.test(said) };
  // What was found is still what was found, but not everything was looked at: the panel says so.
  if (lines.length) found.errors = (found.errors ?? 0) + lines.length;
  return found;
}

// Why a file's text can't be replaced in, or null.
function unfit(text) {
  if (text === null) return "is no longer there";
  if (text.includes("\0") || text.includes("�")) return "is not plain UTF-8 text";
  return null;
}

// A path under an absolute folder: a root of `/` would give `//x` (Herdr's Files, 0.1.19).
// The root keeps the terminal's spelling; only the one slash between is added.
export const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;

const write = (path, on, text, expected) => (on ? remote.write(path, on, text, expected) : writeTextFile(path, text, expected));

// Replaces matches in files of the folder `root`. `plan`: [{ path, edits }], the matches as
// search.parse() gave them. A file is read, changed here and written back only if it is still
// the text that was read; one that is no longer what was searched is left alone. `tick(n)` is
// called before the nth file. Resolves with { changed: [{ path, abs, before, after, count }],
// missed: [{ path, why }] }.
export async function replace(root, on, plan, tick) {
  const changed = [], missed = [];
  for (let i = 0; i < plan.length; i++) {
    const { path, edits } = plan[i], abs = under(root, path);
    tick?.(i + 1);
    let text;
    try { text = await readTextFile(abs, { on }); }
    catch { missed.push({ path, why: "can't be read here (too large, or not text)" }); continue; }
    const why = unfit(text);
    if (why) { missed.push({ path, why }); continue; }
    const out = search.apply(text, edits);
    if (out.stale) { missed.push({ path, why: "changed since the search" }); continue; }
    if (out.text === text) continue;
    try { await write(abs, on, out.text, text); }
    catch (e) { missed.push({ path, why: e instanceof remote.Stale ? "changed while it was replaced" : String(e?.message ?? e) }); continue; }
    changed.push({ path, abs, before: text, after: out.text, count: out.count });
  }
  return { changed, missed };
}

// Takes a replace back: each file gets the text it had, if it is still the text the replace
// left. Resolves with { restored, missed: [{ path, why }] }.
export async function restore(on, files, tick) {
  let restored = 0;
  const missed = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    tick?.(i + 1);
    try {
      const text = await readTextFile(f.abs, { on });
      if (text !== f.after) { missed.push({ path: f.path, why: text === null ? "is no longer there" : "changed since the replace" }); continue; }
      await write(f.abs, on, f.before, f.after);
      restored++;
    } catch (e) { missed.push({ path: f.path, why: String(e?.message ?? e) }); }
  }
  return { restored, missed };
}
