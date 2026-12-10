# The Git backend

Why the Git backend of `mods/git-panel-gpt` and `mods/git-diff` stays in the JavaScript of the
mods: what was measured for issue #23, and what would have to be true for the answer to be
different.

The decision is **no-go**. The Git backend stays where it is. No mod uses a Python or a Node
helper, and no half-migration was left behind; the two prototypes the measurement rests on are
printed in full below, and nothing of them is deployed.

## Why

1. A helper has to run on the machine of the project. The panel runs on remote machines too,
   and only `git`, a shell (`sh`) and the utilities the panel and the diff call there (`stat`,
   `cut`, `sed`, `find`, `head`, `env`, `awk`) are certain to be there. A helper in Python or Node needs its runtime
   on that machine, and nothing in this setup can put one there: `writeTextFile` writes here
   only, `fs/promises` writes under `~/.config/herdr-app`, and the remote machines are not ours
   to install anything on. A helper in `sh` would need no runtime, but then it is the shell the
   guard already is.
2. The transport has no request channel. Herdr's `exec` takes a command and an argv, and nothing
   else: there is no caller-supplied stdin channel, and no file can be written on the remote
   machine. A request would have to travel as an argument, and the source of the helper with it,
   on every call. The size of such a request is bounded by the operating system and not by the
   helper, which is what makes the second criterion of the issue hold only in part.
3. The code does not get smaller. The parsers that a helper would take over are already pure and
   already tested under Node (`mods/git-panel-gpt/git.js`). The part that must not be split is the
   guard: it is a shell program, kept byte-identical in the two mods by
   `docs/tests/git-guard-parity.test.mjs`. A helper would not have to rewrite it - it could call
   it, the way the mods call it with `sh -c` - but it could not own it either: a mod's files are
   its own, so the shell program would have to travel with the helper and be held equal to the two
   copies in the mods, with a parity test of its own.

## What the panel runs today

Every call of Git in the two mods, and what it is. (`gh` is not Git, and the GitHub mod is not
part of this backend.) The issue asks for more than the kind and the target: every call site is
also classified by the parser that reads its answer, by the timeout it runs under, and by whether
it takes part in a check that guards a write. The last three columns say so. The timeout of the
app is 30 s when a call gives none (`herdr.d.ts`), and the panel's writes ask for 120 s.

| Where | What Git is asked | Kind | Target | Parser / output contract | Timeout | Mutation safety |
| --- | --- | --- | --- | --- | --- | --- |
| `git-panel-gpt/main.js` (the survey of a checkout) | `status --porcelain=v2 --branch -z`, `for-each-ref`, `stash list`, `remote`, `diff --numstat -z`, `diff --cached --numstat -z`, `log` | read | local or remote | `parseStatus`, `parseRefs`, `parseStashes`, `parseNumstat`, `parseLog`; the remotes are a plain list of names | 30 s (the default) | none |
| `git-panel-gpt/main.js` (the peek of the folders) | `status --porcelain=v2 --branch -z` | read | local or remote | `parseStatus` | 10 s | none |
| `git-panel-gpt/main.js` (the detail of a commit) | `show -s --format=%B`, `diff --name-status -z`, `diff --numstat -z`, `hash-object -t tree`, `rev-parse --verify`, `ls-tree -r -z` | read | local or remote | `parseNameStatus`, `parseNumstat`; the body and the paths are raw text | 30 s (the default) | none |
| `git-panel-gpt/write.js` (the commit message) | `diff --stat`, `diff`, `log --no-merges` | read | local or remote | raw text: the diff is shown in the editor | 30 s (the default) | none |
| `git-panel-gpt/checkout.js` (the checkouts of a branch) | `rev-parse --git-common-dir`, `symbolic-ref -q HEAD`, `rev-parse --is-inside-work-tree` | read | local or remote | a shell script: the checkouts that are on the branch | 30 s (the default) | none |
| `git-panel-gpt/ops.js` (the repositories under a folder) | none: a `find` in `sh` | read | local or remote | one path per line | 10 s | none |
| `git-panel-gpt/ops.js` (the repository above a folder) | `rev-parse --show-toplevel` | read | local or remote | one path | 30 s (the default) | none |
| `git-panel-gpt/ops.js` (the conflict and the discard checks) | `ls-files --unmerged`, `status --porcelain=v2 -z`, `config --type=bool --get core.ignoreCase` | read | local or remote | `parseStatus`; an empty `ls-files --unmerged` means no conflict | 30 s (the default) | part of it: a conflict refuses the write, and a tracked file that only differs in case would be overwritten refuses the discard |
| `git-panel-gpt/ops.js` (the 20 operations) | fetch, pull, push, forward, switch, track, branch, branch-delete, tag, tag-delete, tag-push, stash, stash-apply, stash-pop, stash-drop, stage, unstage, discard, discard-all, commit | write | local or remote | the exit code and the stderr; the answer is not parsed | 120 s | the guard: the identity, the branch and the refs are rechecked in the same `sh`, in the checkout, on the target |
| `git-panel-gpt/git-guard.js` | `rev-parse`, `stat` (the probe) and the guarded write | read and write | local or remote | lines: the root, the git dir, the common dir and their identities | 30 s (the default) | it is the check itself |
| `git-diff/main.js` (the files of the worktree) | `diff --name-status -z`, `diff --numstat -z` (with `--cached` for the staged ones), `ls-files --others --exclude-standard -z` | read | local or remote | `parseNameStatus`, `parseNumstat`; the untracked ones are paths | 30 s (the default) | none |
| `git-diff/main.js` (the identity of the worktree) | `symbolic-ref -q HEAD`, `rev-parse -q --verify HEAD` | read | local or remote | one branch and one sha | 30 s (the default) | the branch and the sha the request expects |
| `git-diff/main.js` (the files of a commit) | `diff --name-status -z`, `diff --numstat -z`, `hash-object -t tree /dev/null` (the empty tree of a first commit), `rev-parse -q --verify <sha>^3`, `ls-tree -r -z --name-only <sha>^3` (the files a stash had not yet), `show <sha>^3:<path>` (the content of one of them) | read | local or remote | `parseNameStatus`, `parseNumstat`; the paths of a stash are raw text | 30 s (the default) | none |
| `git-diff/main.js` (the files of a branch) | `diff --raw --no-abbrev -z`, `diff --numstat -z` | read | local or remote | `rawFiles`, `parseNumstat` | 30 s (the default) | none |
| `git-diff/review.js` (the range of a branch) | `rev-parse --verify --end-of-options`, `merge-base`, `merge-base --is-ancestor`, `diff -U3` (the patch of a note) | read | local or remote | a sha, a fork point, a patch | 30 s (the default) | none |
| `git-diff/notes.js` (the notes of a branch) | `merge-base --is-ancestor`, `diff --raw --no-renames --no-abbrev -z` | read | local or remote | `rawFiles`, and a mark per path | 30 s (the default) | none |
| `git-diff/main.js` (the patch of a file) | `diff` | read | local or remote | `parse`: the hunks and the rows | 30 s (the default) | the patch to stage must be the patch that was shown |
| `git-diff/main.js` (the context of a gap) | `cat-file blob` | read | local or remote | raw lines | 30 s (the default) | none |
| `git-diff/main.js` (the staging of a hunk) | `apply --cached` | write | local or remote | the exit code and the stderr; the answer is not parsed | 30 s (the default) | the guard, and the patch must be the one that was reviewed |
| `git-diff/git-guard.js` | `rev-parse`, `stat` (the probe) and the guarded write | read and write | local or remote | the same lines as the panel's guard | 30 s (the default) | it is the check itself |

There are two write paths: the panel's operations and the hunk staging of the diff. Both go
through the same guard, in one `sh` process on the selected machine, with argv only, and each mod
keeps its own copy of it (`git-guard-parity.test.mjs` holds the two equal). `git-diff` has its
own diff parser (`git-diff/diff.js`).

The panel owns the state of the panel, but the diff is not a reader of it: `git-diff` keeps a
timer of its own (`TICK` 2000 ms, `main.js:121`) and asks Git for its own lists when they are
stale, and for the lists of a remote machine every `THERE_EVERY` 8000 ms (`main.js:82`, `194`).
The panel asks Git on a timer of its own as well (`TICK` 1500 ms, `main.js:71`, `227`). So two
mods already ask Git on their own, and a helper must not add a third.

The two mods do not read Git the same way, and the difference matters for paths: the panel's
reads carry `--no-optional-locks` and the two `core.fsmonitor`/`diff.autoRefreshIndex` settings,
and the diff's carry `--literal-pathspecs` as well, so that a path is that file and no other
(`*`, `[` and a first `:` are patterns otherwise). The writes of the panel carry
`--literal-pathspecs` too.

## What Herdr's `exec` really does

Measured in the app itself (a throwaway mod that ran the calls and wrote the answers down; the
probe is printed in full below). The app installed on this machine is 0.1.21; the repository is
written for 0.1.20 - the mods are pinned to that version and `docs/herdr.md` names it as the one
whose API it uses - and the `exec` contract is the one the app's own manual (`AGENTS.md`) and
`herdr.d.ts` describe. The measurement is of 0.1.21: what is said below about 0.1.20 rests on
the documented contract of that version, not on a measurement of it.

```
exec(command, args, { cwd, on, timeout }) -> { code, stdout, stderr }
```

| What was asked | What came back |
| --- | --- |
| `sh -c 'echo out; echo err >&2; exit 7'` | `code` 7, `stdout` "out\n", `stderr` "err\n": the streams are apart and the code is true |
| argv `-x`, `--upload-pack=evil`, `a b`, `a\tb`, `a\nb`, `*`, `a:b`, `a;b`, ``, ` leading`, `'q'`, `$(id)`, `` `id` `` | every value arrived byte for byte: nothing was read as an option, and no shell touched it |
| `cwd: "/tmp"` | `pwd` said `/tmp` |
| `timeout: 800` on `sleep 5` | rejected: "`sh` took longer than 0.8 s and was stopped" |
| `sh -c cat` | came back at once with nothing: there is no caller-supplied stdin channel (the child observes EOF at once) |
| `on: "no-such-machine"` | rejected: "unknown machine": no local fallback |
| a program that is not installed | rejected: "cannot run ...: No such file or directory" |

The absence of an stdin parameter is a fact about the documented `exec` contract (command, argv,
`cwd`, `timeout` - nothing else). The `sh -c cat` probe is the behavioural confirmation of it:
the child observes EOF at once, which is what a missing stdin channel looks like from inside the
process. It cannot distinguish a closed stdin from one wired to EOF, so the contract, not the
probe, is the primary evidence.

So: argv is exact, the streams and the exit code are honest, a timeout is a rejection, there is no
caller-supplied stdin channel, and an unknown machine is an error and never a quiet change of
target. A machine that is known but unreachable was not measured: no machine is configured here,
and the contract says a failed remote call is an error and never a local fallback. A remote
machine is reached through herdr-core, which the app's manual says has the same contract; no
remote call was measured here, so the remote behaviour stays unverified.

### The probe, in full, and how to repeat the measurement

The measurement above was made by a throwaway mod in `~/.config/herdr-app/mods/execprobe`. The
mod is not in this repository, but its source is here, so that anybody can repeat the measurement.

`~/.config/herdr-app/mods/execprobe/mod.json`:

```json
{
  "place": "none",
  "title": "ExecProbe"
}```

`~/.config/herdr-app/mods/execprobe/main.js`:

```javascript
import { View, div } from "gpui-kit";
import { exec } from "herdr";

export default class ExecProbe extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => {
      const out = [];
      const rec = async (name, fn) => {
        try { out.push([name, await fn()]); }
        catch (e) { out.push([name, { rejected: String(e && e.message ? e.message : e) }]); }
      };
      await rec("exit7", () => exec("sh", ["-c", "echo out; echo err >&2; exit 7"]));
      const weird = ["-x", "--upload-pack=evil", "a b", "a\tb", "a\nb", "*", "a:b", "a;b", "", " leading", "'q'", "$(id)", "`id`"];
      await rec("argv", async () => {
        const r = await exec("sh", ["-c", 'for a in "$@"; do printf "[%s]" "$a"; done', "probe"].concat(weird));
        return { stdout: r.stdout, code: r.code };
      });
      await rec("cwd", async () => {
        const r = await exec("sh", ["-c", "pwd"], { cwd: "/tmp" });
        return { stdout: r.stdout, code: r.code };
      });
      await rec("timeout", () => exec("sh", ["-c", "sleep 5"], { timeout: 800 }));
      await rec("stdin", () => exec("sh", ["-c", "cat"], { timeout: 1500 }));
      await rec("remote-missing", () => exec("sh", ["-c", "echo hi"], { on: "no-such-machine", timeout: 5000 }));
      await rec("no-program", () => exec("definitely-not-a-program-xyz", ["a"], { timeout: 5000 }));
      await rec("git", async () => {
        const r = await exec("git", ["--version"]);
        return { stdout: r.stdout, code: r.code };
      });
      await rec("python3", async () => {
        const r = await exec("python3", ["-c", "import sys; print(sys.version.split()[0])"]);
        return { stdout: r.stdout, code: r.code };
      });
      await rec("node", async () => {
        const r = await exec("node", ["--version"]);
        return { stdout: r.stdout, code: r.code };
      });
      const json = JSON.stringify(out);
      await exec("sh", ["-c", 'printf "%s" "$1" > /tmp/execprobe-out.json', "sh", json]);
      cx.notify();
    });
  }

  render(cx) {
    return div({ children: [] });
  }
}```

To repeat it: put those two files in that folder, open the mod in the app, and read
`/tmp/execprobe-out.json`, which the probe writes with the raw answers:

```json
[
  ['exit7', {"code": 7, "stdout": "out\n", "stderr": "err\n"}],
  ['argv', {"stdout": "[-x][--upload-pack=evil][a b][a\tb][a\nb][*][a:b][a;b][][ leading]['q'][$(id)][`id`]", "code": 0}],
  ['cwd', {"stdout": "/tmp\n", "code": 0}],
  ['timeout', {"rejected": "`herdr.exec`: sh took longer than 0.8 s and was stopped"}],
  ['stdin', {"code": 0, "stdout": "", "stderr": ""}],
  ['remote-missing', {"rejected": "`herdr.exec`: unknown machine \"no-such-machine\""}],
  ['no-program', {"rejected": "`herdr.exec`: cannot run definitely-not-a-program-xyz: No such file or directory (os error 2)"}],
  ['git', {"stdout": "git version 2.56.0\n", "code": 0}],
  ['python3', {"stdout": "3.14.8\n", "code": 0}],
  ['node', {"stdout": "v26.13.0\n", "code": 0}]
]
```

The probe has to run inside the app: `herdr.exec` is not a program of the shell, and there is no
way to call it from a terminal.

## The runtime on each target

| Target | What is certain there | What a helper would need |
| --- | --- | --- |
| this machine | `git` 2.56.0, `sh`, `stat`, `cut`, `sed`, `find`, `head`, `env`, `awk`, `node` 26.13.0, `python3` 3.14.8 | nothing, if it is a file in the home |
| a remote machine (an ssh host of the user's) | `git`, a shell (`sh`) and the utilities the panel and the diff call there (`stat`, `cut`, `sed`, `find`, `head`, `env`, `awk`): they need them today, and `docs/herdr.md` says so | `node` or `python3` on that machine |

The second row is the whole decision. `stat`, `cut`, `sed`, `find`, `head`, `env` and `awk` are not
builtins of a shell: the guard uses `stat` (with `cut` and `sed`) for the identity of the
checkout, the panel uses `find` and `head` for the repositories under a folder, the network
operations run `env GIT_TERMINAL_PROMPT=0 git ...`, and the diff reads the context of a gap with
`git cat-file blob ... | LC_ALL=C awk ...`, so all of them run on the machine of the project,
remote included, and all of them have to be there already. What a helper would add is not another
program of that kind but a runtime - `node` or `python3` - that the machines promise nothing about.

The remote machines are not in this repository and are not managed by it: `chezmoi apply` fills the home of this machine, and the app cannot write on a
remote machine (`writeTextFile` is here only). A file on the remote machine is therefore not
needed: the source of a helper can travel as an argument on every call (`node -e`, `python3 -c`).
The runtime, though, would have to be there already, and nothing promises it.

There is no remote machine in this setup to measure: `hc machine ls` says none. So the remote
half of the matrix could not be run here; it is answered from the contract above, not from a
measurement.

## The prototypes

Two of them, in a throwaway folder, over the same requests, in a throwaway repository with files
whose names are `a b.txt`, `a\tb.txt`, `a\nb.txt`, `-dash.txt`, `a:b.txt`, `star*.txt`,
`$(id).txt` and `` `id`.txt ``:

| | Python (stdlib only, `argparse`) | Node (reusing `git.js`) |
| --- | --- | --- |
| lines (counted in the file as printed below) | 135, of them 120 not blank | 23, of them 22 not blank |
| `status` (a read) | every one of the nine names, byte for byte, and the same shape as the panel's own answer | the same, and equal to the Python answer |
| `diff` (a read) | the file, its mark and its counts, for a name with a space, a glob, a leading dash and a newline | the same, and equal to the Python answer |
| `stage` (a safe write) | works, with `--` before the paths | the same |
| `discard` (kept as a stash) | the change becomes a stash, the file returns to the committed content, and applying the stash brings the change back - measured, below | the same |
| one JSON argument | bounded: a request that is too big, is not JSON, has no known command or has paths that are not strings is refused | - |
| one JSON answer | bounded: an answer over 64 KB is refused | the same |

Both prototypes read with `--literal-pathspecs` and put `--` before the paths, as the diff mod
does and as the panel's writes do, so that a path is that file and no other: `*`, `[` and a first
`:` are patterns otherwise. The Node prototype adds the flag to the `READ` of `git.js`, which does
not carry it (the panel's reads do not need it: it reads the whole worktree).

A branch, a remote and a stash are names, not paths, and the prototypes say nothing about them:
they implement `status`, `diff`, `stage` and `discard` only, and no name of that kind was put
through them. Step 6 of the issue asks for that proof - a name that looks like an option must not
become an option of Git - and it stays open here. What the panel's own code does with such a name
is a separate question, and this spike did not evaluate it.

The difference is visible. In a repository with `star*.txt` and `star1.txt` beside each other,
`git diff --name-only -- 'star*.txt'` answers with both of them, while both prototypes answer
with `star*.txt` alone.

The two answers are equal, not only for the nine names of the fixture - eight unusual ones and
the plain `plain.txt`: a file that becomes a symlink (a typechange) is marked the same by both, and
so is a file in the middle of a merge conflict (the mark `!`). The Python prototype answers the same shape as the panel's own `parseStatus`, so the
comparison is of the whole answer and not of a part of it.

The difference in size is the argument against the migration: in Node the prototype is twenty-three
lines, because the parsers of `git.js` are pure and already there; in Python the same prototype
is a hundred and thirty-five lines, because the parsers had to be written again. The parsers are
the part that would move, and they are the part that is already cheapest where it is.

The transports behaved as the issue asked: argv values stayed exact, a path that starts with a
dash needs the `--` before it, and one JSON argument - the transport of the Python prototype
only - is bounded and exact as well, but it is visible in the process arguments, and `argparse` and
`node` disagree about where the separator goes, so the contract has to be written down for each of
them. The typed-argv transport has no
limit of its own: it is bounded by the size of an argument and by the number of arguments, which
the operating system sets, and a request with too many paths, or with paths too long, fails at the
invocation boundary rather than at a limit of the helper's. The JSON transport is bounded by the
size of an argument too, and there the prototype adds a limit of its own (4096 bytes) and refuses
a request that is too big, that is not JSON, that has no known command or whose paths are not
strings. The answer is bounded as well (64 KB), because a worktree of a million files would
otherwise answer for ever: the prototypes refuse an answer that is too big, and say so on stderr.

A third transport was looked at and refused: the request file. A file can be written on this
machine - `writeTextFile` writes here only, and `fs/promises` writes under `~/.config/herdr-app` -
but not on a remote one, so a helper that reads its request from a file would work here and would
need a second transport, the argv, for every remote machine. That is the split the issue warns
against, and the file would also say on disk what a write is about to do. The two transports above
are the same on every machine, so they are the ones that were compared.

What the prototypes do not cover: the diff pane of the mods also parses the patch of a file into
hunks and rows (`git-diff/diff.js`, 238 lines). The prototypes stop at the file level of a diff,
so the hunks contract is untested here.

### The sequencing, and what the write experiments were allowed to touch

The issue stops the spike at the prerequisite of #22: until #22 is merged with its fail-closed
correction, no Git write may be prototyped. #22 is closed and merged - PR #28 at `703b32a` on
2026-12-09 at 14:09, the follow-up PR #34 at `7310b8a` at 14:52 - and the guard now fails closed:
`git-guard.js` refuses the write when the identity cannot be read (`!at.dirId || !at.commonId`),
and it refuses it again when the re-probed identity is not the one the request carries. The write
experiments of the prototypes ran from 14:50 on 2026-12-09, that is after the merge of 14:09 that
brought the fail-closed correction, and the reproduction printed below was run again afterwards,
with the whole of #22 in place.

What the experiments touched: one throwaway repository that the reproduction creates itself, in a
folder under /tmp. No real checkout, no remote machine, no guard and no mod were involved, and
nothing outside that repository was written to. The experiments therefore say what the transport
and the parsers do; they say nothing about the write-safety contract, which is the guard's job and
which the prototypes do not have - that is why the fourth criterion of the issue holds only in part.

No `typer` and no `pydantic` were used: they would raise the floor of Python on a machine that
promises none, and the plain `argparse` and the plain JSON of the prototypes answer the question
without them. The alternative the issue names for the JSON transport - `pydantic` v2
`TypeAdapter.validate_json()` - was therefore not tried: the request of the Python prototype is
parsed with `json.loads()` and checked by hand. That comparison was left out on purpose, not by
oversight: the gate of the first criterion is decided before the JSON transport matters, and a
`pydantic` dependency would have to be pinned and installed on a machine that promises no runtime
at all. What the plain JSON shows is enough for that gate - the request travels as one argument,
it is bounded, and it is refused when it is malformed.

### The prototypes, in full, and how to reproduce the numbers

The Python prototype, `gitp.py` (standard library only). The lines are counted in the file as
it is printed below, the fence excluded: 135 lines, 120 of them not blank.

```python
#!/usr/bin/env python3
"""Prototype: a Git backend CLI in stdlib-only Python. JSON on stdout, diagnostics on stderr."""
import argparse, json, subprocess, sys

READ = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"]
# The JSON request is bounded: an argument is not a channel, so its size is a limit of ours.
MAX = 4096
# The answer is bounded too: a worktree of a million files would otherwise answer for ever.
MAX_OUT = 65536


def git(*args):
    p = subprocess.run(["git", *READ, *args], capture_output=True, text=True)
    if p.returncode != 0:
        sys.stderr.write(p.stderr)
        sys.exit(p.returncode or 1)
    return p


def status():
    out = {"branch": None, "oid": None, "upstream": None, "ahead": 0, "behind": 0, "staged": [], "unstaged": []}
    text = git("status", "--porcelain=v2", "--branch", "-z", "--no-renames", "--untracked-files=all").stdout
    for entry in text.split("\0"):
        if not entry:
            continue
        if entry.startswith("# "):
            key, _, value = entry[2:].partition(" ")
            if key == "branch.oid":
                out["oid"] = None if value == "(initial)" else value
            elif key == "branch.head":
                out["branch"] = None if value == "(detached)" else value
            elif key == "branch.upstream":
                out["upstream"] = value
            elif key == "branch.ab":
                out["ahead"] = int("+" in value and value.split("+")[1].split()[0] or 0)
                out["behind"] = int("-" in value and value.split("-")[1].split()[0] or 0)
            continue
        kind = entry[0]
        if kind == "?":
            out["unstaged"].append({"path": entry[2:], "mark": "U"})
        elif kind == "u":
            out["unstaged"].append({"path": " ".join(entry.split(" ")[10:]), "mark": "!"})
        elif kind == "1":
            xy, path = entry[2:4], entry.split(" ")[8:]
            path = " ".join(path)
            if xy[0] != ".":
                out["staged"].append({"path": path, "mark": "M" if xy[0] == "T" else xy[0]})
            if xy[1] != ".":
                out["unstaged"].append({"path": path, "mark": "M" if xy[1] == "T" else xy[1]})
    return out


def diff(paths):
    names = git("diff", "--name-status", "-z", "--no-renames", "--", *paths).stdout
    counts = git("diff", "--numstat", "-z", "--no-renames", "--", *paths).stdout
    lines = {}
    for entry in counts.split("\0"):
        if not entry:
            continue
        add, dele, *rest = entry.split("\t")
        path = "\t".join(rest)
        lines[path] = {"add": int(add) if add.isdigit() else 0, "del": int(dele) if dele.isdigit() else 0, "binary": not add.isdigit()}
    out = []
    fields = names.split("\0")
    for i in range(0, len(fields) - 1, 2):
        if not fields[i]:
            continue
        path = fields[i + 1]
        mark = fields[i][0]
        out.append({"path": path, "mark": "M" if mark == "T" else mark, **lines.get(path, {})})
    return {"files": out}


def request(text):
    if len(text.encode()) > MAX:
        sys.stderr.write("the request is too big\n")
        sys.exit(2)
    try:
        req = json.loads(text)
    except ValueError:
        sys.stderr.write("the request is not JSON\n")
        sys.exit(2)
    if not isinstance(req, dict) or req.get("cmd") not in ("status", "stage"):
        sys.stderr.write("the request has no known command\n")
        sys.exit(2)
    paths = req.get("paths", [])
    if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
        sys.stderr.write("the paths of the request are not strings\n")
        sys.exit(2)
    return req


def emit(out):
    text = json.dumps(out)
    if len(text.encode()) > MAX_OUT:
        sys.stderr.write("the answer is too big\n")
        sys.exit(2)
    sys.stdout.write(text + "\n")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    d = sub.add_parser("diff")
    d.add_argument("paths", nargs="*", default=[])
    s = sub.add_parser("stage")
    s.add_argument("paths", nargs="*", default=[])
    j = sub.add_parser("json")
    j.add_argument("req")
    x = sub.add_parser("discard")
    x.add_argument("path")
    a = ap.parse_args()
    if a.cmd == "json":
        req = request(a.req)
        if req["cmd"] == "stage":
            git("add", "-A", "--", *req.get("paths", []))
            out = {"ok": True}
        else:
            out = status()
    elif a.cmd == "status":
        out = status()
    elif a.cmd == "diff":
        out = diff(a.paths)
    elif a.cmd == "stage":
        git("add", "-A", "--", *a.paths) if a.paths else git("add", "-A")
        out = {"ok": True}
    else:
        git("stash", "push", "--include-untracked", "-m", "Discarded: " + a.path, "--", a.path)
        out = {"ok": True, "recoverable": True}
    emit(out)


if __name__ == "__main__":
    main()
```

The Node prototype, `gitp.mjs`, which reads the parsers of the panel instead of writing them
again (the import below points at the panel's own `git.js`; put the file next to a copy of it, or
change the path to the file in your checkout). The lines are counted in the file as it is printed
below, the fence excluded: 23 lines, 22 of them not blank.

```javascript
// Prototype: the same backend in Node, reusing the panel's own parsers.
import { execFileSync } from "node:child_process";
import { READ, parseStatus, statusArgs, parseNumstat, parseNameStatus } from "./git-panel-gpt/git.js";

const git = (...args) => execFileSync("git", ["--literal-pathspecs", ...READ, ...args], { encoding: "utf8" });
const MAX_OUT = 65536;
const out = (o) => {
  const s = JSON.stringify(o);
  if (Buffer.byteLength(s) > MAX_OUT) { process.stderr.write("the answer is too big\n"); process.exit(2); }
  process.stdout.write(s + "\n");
};
const cmd = process.argv[2];
const paths = process.argv.slice(3);
if (paths[0] === "--") paths.shift();
if (cmd === "status") out(parseStatus(git(...statusArgs)));
else if (cmd === "diff") {
  const names = parseNameStatus(git("diff", "--name-status", "-z", "--no-renames", "--", ...paths));
  const counts = parseNumstat(git("diff", "--numstat", "-z", "--no-renames", "--", ...paths));
  out({ files: names.map((f) => ({ path: f.path, mark: f.mark, ...(counts[f.path] ?? {}) })) });
}
else if (cmd === "stage") { git("add", "-A", "--", ...paths); out({ ok: true }); }
else if (cmd === "discard") { git("stash", "push", "--include-untracked", "-m", "Discarded: " + paths[0], "--", paths[0]); out({ ok: true, recoverable: true }); }
else { process.stderr.write("unknown command\n"); process.exit(2); }
```


The measurement, step by step. Put the two prototypes and a copy of the panel's `git.js` in one
folder (`gitp.py`, `gitp.mjs`, `git-panel-gpt/git.js`), and make the throwaway repositories
subfolders of it: every command below runs in such a subfolder, and the prototypes are one level
up.

The fixture first: the nine names are created, committed, and changed here - `x\n` in the first
block, `changed\n` in the second - and then the reads, the writes and the refusals follow:

```
mkdir -p throwaway && cd throwaway
git init -q . && git config user.email a@b.c && git config user.name a
git commit -q --allow-empty -m init
python3 - <<'EOF'
names = ["plain.txt", "a b.txt", "a\tb.txt", "a\nb.txt", "-dash.txt", "a:b.txt", "star*.txt", "$(id).txt", "`id`.txt"]
for n in names:
    open(n, "w").write("x\n")
EOF
git add -A && git commit -q -m files
python3 - <<'EOF'
names = ["plain.txt", "a b.txt", "a\tb.txt", "a\nb.txt", "-dash.txt", "a:b.txt", "star*.txt", "$(id).txt", "`id`.txt"]
for n in names:
    open(n, "w").write("changed\n")
EOF

python3 ../gitp.py status            # the nine paths, byte for byte
node     ../gitp.mjs status          # the same answer, mark for mark
python3 ../gitp.py diff -- "a b.txt"    && node ../gitp.mjs diff -- "a b.txt"
python3 ../gitp.py diff -- "star*.txt"  && node ../gitp.mjs diff -- "star*.txt"
python3 ../gitp.py diff -- -dash.txt     && node ../gitp.mjs diff -- -dash.txt
python3 ../gitp.py diff -- $'a\nb.txt' && node ../gitp.mjs diff -- $'a\nb.txt'
# the four diffs are the same in both, and the paths are the unusual names themselves
python3 ../gitp.py stage -- "a b.txt"    && node ../gitp.mjs stage -- "a b.txt"
python3 ../gitp.py stage -- -dash.txt     && node ../gitp.mjs stage -- -dash.txt
git diff --cached --name-only     # the two staged paths
python3 ../gitp.py json '{"cmd":"stage","paths":["star*.txt"]}'
git diff --cached --name-only     # the third path
python3 ../gitp.py json "$(python3 -c 'import json; print(json.dumps({"cmd":"status","pad":"x"*5000}))')"
# refused: the request is too big
python3 ../gitp.py json '{oops'                              # refused: the request is not JSON
python3 ../gitp.py json '{"cmd":"rm"}'                      # refused: no known command
python3 ../gitp.py json '{"cmd":"stage","paths":[7]}'      # refused: the paths are not strings
python3 ../gitp.py discard $'a\tb.txt' && node ../gitp.mjs discard $'a\nb.txt'
git stash list                    # two stashes, the changes kept
cat $'a\tb.txt' $'a\nb.txt'       # both are back to the committed content: "x"
git stash apply 'stash@{0}' && cat $'a\nb.txt'   # the change is back: "changed"
git stash apply 'stash@{1}' && cat $'a\tb.txt'   # the same for the other one
```

The recovery of a discarded change was measured, not assumed: after the two discards the two
files hold the committed content again, `x`, and applying the two stashes brings the change back
into each of them, `changed`, in both prototypes.

The literal path, in a repository of its own (a glob would match both files):

```
cd .. && mkdir -p glob && cd glob
git init -q . && git config user.email a@b.c && git config user.name a
printf 'x\n' > 'star*.txt' && printf 'x\n' > star1.txt
git add -A && git commit -q -m files
printf 'y\n' > 'star*.txt' && printf 'y\n' > star1.txt
git diff --name-only -- 'star*.txt'   # two paths: star*.txt and star1.txt
python3 ../gitp.py diff -- 'star*.txt'   # one path: star*.txt
node     ../gitp.mjs diff -- 'star*.txt' # the same one path
```

And the two cases that are not odd names, in the repository of the first block again (a file
that becomes a symlink, and a merge in conflict):

```
cd ../throwaway
rm plain.txt && ln -s plain-link plain.txt    # a file that becomes a symlink
python3 ../gitp.py status            # plain.txt, marked M by the panel's own rule for a typechange
node     ../gitp.mjs status          # the same answer, mark for mark
python3 ../gitp.py diff -- plain.txt && node ../gitp.mjs diff -- plain.txt   # the same answer

git checkout -b other
printf 'other\n' > conflict.txt && git add conflict.txt && git commit -q -m other
git checkout -
printf 'mine\n' > conflict.txt && git add conflict.txt && git commit -q -m mine
git merge other -m merge         # a conflict in conflict.txt
python3 ../gitp.py status            # conflict.txt, marked ! (a conflict), in unstaged only
node     ../gitp.mjs status          # the same answer
```

And the bound of the answer, in a repository with three thousand files:

```
cd .. && mkdir -p many && cd many
git init -q . && git config user.email a@b.c && git config user.name a
python3 -c "[open('f%05d.txt' % i, 'w').write('x\n') for i in range(3000)]"
git add -A && git commit -q -m many
python3 -c "[open('f%05d.txt' % i, 'w').write('y\n') for i in range(3000)]"
python3 ../gitp.py status            # refused: the answer is too big
node     ../gitp.mjs status          # refused: the same
```

## The criteria, one by one

- [ ] **The helper can be invoked on every target where the panel is supported.** No: nothing
  promises a runtime on a remote machine, and the setup cannot put one there.
- [ ] **The transport is safe and bounded without stdin, shell interpolation or temporary files.**
  Only in part, and the part that fails is the typed-argv transport: it is bounded by the
  operating system and not by the helper, so the request has no size of its own - the size and the
  number of the arguments are the operating system's, and a request with too many paths fails at
  the invocation boundary instead of being refused by the helper. The JSON transport of the
  Python prototype has a bound of its own, 4096 bytes, and the answer is bounded at 64 KB in both
  prototypes and refused when it is too big; the Node prototype has no JSON transport. What holds
  in both is the rest: no caller-supplied stdin channel, no shell and no temporary file. The Node
  prototype has no limit of its own on the request either: its typed-argv transport is bounded by
  the operating system, exactly like the Python one. (The runtime that would run it is the
  question of the first criterion.)
- [ ] **The helper is deployed reproducibly with the dotfiles, with no network at apply or
  startup.** For this machine, yes. For a remote machine, no: the dotfiles do not reach it.
- [ ] **The prototype preserves identity, fresh refs, literal paths, conflicts, recoverable
  discard and explicit network operations.** Only partly: the prototypes have no guard at all, and
  the guard is the part that must not be split. They also implement no network operation at all -
  neither fetch, nor pull, nor push - so that half of the criterion was not measured by them
  either.
- [ ] **Both mods can use one backend contract without a second state owner.** Not yet: the
  contract could be shared on paper, but the code has two pollers today - the panel, and the diff,
  which refreshes its own lists every `TICK` 2000 ms. A helper would have to answer the lists of
  the diff and must not poll in its own right; step 4 of the refactor below is what would make the
  invariant true.
- [ ] **The total code and tests get smaller.** Not demonstrated, so it does not hold: the source
  of the prototype is bigger - 135 lines of Python against 23 lines of Node that reuses what is
  there, and the guard to carry along and keep equal on top of it - but the total implementation,
  the tests and the maintenance burden of a finished backend were never measured, so the counts of
  a prototype neither prove nor disprove the criterion.
- [ ] **Any runtime dependency is pinned and available everywhere.** No: `node` and `python3` are
  here, and neither is promised on a remote machine. `typer` and `pydantic` would add a floor of
  Python that the machine does not promise either.
- [x] **The existing Node tests and the Herdr smoke tests still check the boundary.** Yes, and
  they are the reason the parsers are cheap to move: they are already outside the app.

Five of the eight fail: the first, the third, the fifth, the sixth and the seventh. The second and
the fourth hold only in part, and only the eighth holds. Two of the failures are the gate the
issue names: the helper cannot be invoked on every target, and it cannot be deployed there.

## The bounded refactor, instead

What the no-go path leaves for a separate issue, with the tools this repository already uses
(Node built-ins, the Git CLI, ripgrep, standalone shell scripts):

1. Keep the guard one file and one copy per mod. The parity test keeps the two copies equal; a
   shared copy cannot live in one mod, because a mod's files are its own.
2. Move the pure Git arguments and parsers of `git.js` and `diff.js` into files that only import
   from Node built-ins, and test them there. They are the part that is already outside the app.
3. Move the argv of the panel's operations into the pure file, so that a write is one line of
   data (`{ op, args }`) and the guard is the only place that runs it. Then the contract of a write
   is one test file, not one per mod. The diff has a second write path of its own - the staging of
   a hunk (`apply --cached`), guarded by its own copy of the same guard - and that path needs the
   same treatment, because the plan above describes only the panel's operations and the write
   boundary of the two mods is not complete without it.
4. Keep `git-panel-gpt` the one that polls, and let `git-diff` ask it. The diff polls its own
   lists today (`TICK` 2000 ms), so this step is what would take the second poller away. The way
   to carry the lists would be the shared state the two mods already use for the request itself
   (`setShared`/`shared`, the key `git-diff.open`): the protocol of publishing the lists would be
   new and is left to be settled in #33, the way to carry it is not. The panel would publish the lists it read under a key of its
   own, the diff would read that key instead of asking Git, and the key would carry the checkout,
   the machine and the time, so that a change of any of them throws the answer away. The diff
   would draw what the panel published and ask for it again when the panel publishes a new one:
   nothing new to install, and nothing new to run. What the panel would publish, and what the diff
   does with a publication that is stale, are part of that new contract and are not settled here:
   only the diff-opening request is published today, and the diff reads Git for itself.

None of this needs a runtime on a remote machine, and none of it splits the write boundary. It is
tracked as issue #33.

## The acceptance criteria of the issue

The issue asks for more than the eight go/no-go criteria, and this evaluation answers them like
this:

| The acceptance criterion | What was done |
| --- | --- |
| record the exact Herdr version and prove local and remote invocation, stdout, stderr, exit code and timeout | **half of it, and the half that is missing stays missing**: the version is recorded (0.1.21 on this machine, where the measurement was made; the repository is written for 0.1.20) and the local half was measured in the app, but 0.1.20 was not run and no remote call was measured. The local half was measured with `sh`: `node` and `python3` were checked for presence and version only, so their own invocation behaviour is not measured either |
| verify the runtime presence, the version and the deployment on every supported target | **as far as it could be**: `node` and `python3` were run here; a remote machine could not be checked, because none is configured here, so its answer comes from the contract - and that answer is the decision |
| compare the total code, the tests, the dependency and the runtime footprint against the current implementation | **partial**: only the size of the prototype source was measured - 135 lines of Python against 23 lines of Node - and the parsers that would move are already outside the app. The total implementation, the tests and the maintenance burden of a complete backend were **not** measured, so the comparison covers the prototypes and not a finished backend |
| the JSON transport of the prototype (spike item 5) compared with the alternative the issue names | **not evaluated**: the `pydantic` v2 `TypeAdapter.validate_json()` transport was never run and never measured, so it is an untested alternative and not a substitute for anything. It was left out on purpose, because the runtime-availability gate of the first criterion is decided before the JSON transport matters, and because a `pydantic` dependency would have to be pinned and installed on a machine that promises no runtime at all. The plain JSON of the prototype was enough for that gate: the request travels as one argument, it is bounded, and it is refused when it is malformed |
| the recommendation chooses Node, Python or no migration, and says why | **done**: no-go - neither runtime is promised on a remote machine, and the deployment has no way to put one there |
| if no-go, a bounded refactor plan with the tools the project already has | **done**: the four steps below |

## What was not checked

- The app on this machine is 0.1.21; the repository is written for 0.1.20, and the mods are
  `cloned_from` 0.1.20. The `exec` contract measured here is the one the app's manual and
  `herdr.d.ts` describe, and 0.1.20's was not run.
- No remote machine is configured here, so no remote call was measured. The remote row of the
  matrix comes from the contract, not from a measurement.
- A machine that is known but unreachable was not measured either: the probe asked for a machine
  that does not exist, and the answer was "unknown machine".
- The prototypes implement no network operation: no fetch, no pull, no push. The explicit network
  actions of the panel were not measured by them.
- The prototypes are not the panel: they carry no guard, and no hunk staging, and they were not
  wired into the mods.
- The `pydantic` v2 `TypeAdapter.validate_json()` JSON transport was never run: the comparison of
  the spike item 5 is an untested alternative, not a measured one.
- Only the prototype source was counted. The total implementation, the tests and the maintenance
  burden of a complete backend were not measured.
- The option-safety of a branch, a remote or a stash name was not proved: the prototypes
  implement `status`, `diff`, `stage` and `discard` only, so no name of that kind went through
  them. Step 6 of the issue asks for that proof, and it stays open.
