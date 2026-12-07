// Saving a file on another machine: the file is written as a whole or not at all, and a file
// that is no longer what was read is not written over. The script is run as it is run there.
//
// The same script saves the file of the file explorer and the file of the project search: both
// copies are run through this suite, so that they cannot drift apart.
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

export function remoteSuite(REMOTE, title) {
describe(title, () => {

  // The scripts the mod ran, the PATH they are run with, and what another program does while
  // they run.
  let path = process.env.PATH, onTheWay = null, broken = null;
  // The app home: the mod reads the script of the save from it.
  const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));
  const host = {
    appHome: () => APP,
    readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
    exec: (cmd, args) => {
      if (cmd !== "sh") return Promise.resolve({ code: 127, stdout: "", stderr: `${cmd} is not here` });
      const asked = args.slice(3);
      onTheWay?.(asked);
      if (broken === "*" || (broken instanceof Set && broken.has(asked[0]))) return Promise.reject(new Error("the machine went away"));
      const done = sh(args[1], asked, { env: { ...process.env, PATH: path } });
      return Promise.resolve(done);
    },
  };
  const { write, pieces, Stale, script } = functionsFrom(REMOTE, host, ["write", "pieces", "Stale", "script"]);
  // The script the mod runs: the file of its own, which it reads when it needs it.
  let SCRIPT = "";
  before(async () => { SCRIPT = await script(); });

  const read = (file) => readFileSync(file, "utf8");
  const write_ = (file, text) => writeFileSync(file, text);
  // What is left of a save beside the file: nothing.
  const leftovers = (dir) => readdirSync(dir).filter((n) => n.includes("herdr"));
  // The locks of the saves are kept here, not in the folder of the account. The place is set
  // when the suite runs: the other suite has locks of its own.
  const locks = scratch("locks");
  before(() => { process.env.XDG_RUNTIME_DIR = locks; });
  // The number the lock of a file is named after: the file itself, the way the script names
  // it -- the folder it is in in one shape, the name of the file added to it.
  const canonical = (path) => {
    const dir = dirname(path), base = basename(path);
    const real = spawnSync("sh", ["-c", 'cd -P "$1" && pwd -P', "sh", dir], { encoding: "utf8" }).stdout.trim();
    return `${real || dir}/${base}`;
  };
  const cksum = (path) => spawnSync("sh", ["-c", 'printf %s "$1" | cksum | cut -d " " -f 1', "sh", canonical(path)], { encoding: "utf8" }).stdout.trim();

  it("a file is written, and nothing of the save is left beside it", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    await write(file, null, "new", "old");
    assert.equal(read(file), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the mode of the file is kept", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.sh");
    write_(file, "old");
    chmodSync(file, 0o750);
    await write(file, null, "new", "old");
    assert.equal(statSync(file).mode & 0o777, 0o750);
  });

  it("the setuid and setgid bits of the file are kept", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.sh");
    write_(file, "old");
    // The text is written before the attributes are put on the file: writing it first would
    // take the setuid bit and the setgid bit away.
    chmodSync(file, 0o4755);
    await write(file, null, "new", "old");
    assert.equal(statSync(file).mode & 0o7777, 0o4755, "the setuid bit is kept");
    chmodSync(file, 0o2755);
    await write(file, null, "newer", "new");
    assert.equal(statSync(file).mode & 0o7777, 0o2755, "the setgid bit is kept");
  });

  it("the capabilities of the file are kept", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.sh");
    write_(file, "old");
    // What the program is allowed to do is part of the file: the copy that takes its place
    // keeps it, or the save is not made.
    const set = spawnSync("sh", ["-c", 'setcap cap_net_bind_service+ep "$1"', "sh", file], { encoding: "utf8" });
    if (set.status !== 0) return; // this account cannot give a file capabilities: nothing to keep
    await write(file, null, "new", "old");
    const got = spawnSync("sh", ["-c", 'getcap "$1"', "sh", file], { encoding: "utf8" }).stdout.trim();
    assert.match(got, /cap_net_bind_service/);
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file that is not there is made", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    await write(file, null, "new", null);
    assert.equal(read(file), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file that changed after it was read is not written over", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // Another program writes the file while the save is on its way.
    onTheWay = (args) => { if (args[0] === "done") write_(file, "somebody else"); };
    try {
      await assert.rejects(() => write(file, null, "new", "old"), Stale);
    } finally { onTheWay = null; }
    assert.equal(read(file), "somebody else");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file that was already changed when the save starts leaves nothing behind", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "somebody else");
    // The file is not what the editor read before the save started: the save is stale, and the
    // copy that was made of the file to compare it with is removed.
    await assert.rejects(() => write(file, null, "new", "old"), Stale);
    assert.equal(read(file), "somebody else");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file that was made after it was read is not written over", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    onTheWay = (args) => { if (args[0] === "done") write_(file, "somebody else"); };
    try {
      await assert.rejects(() => write(file, null, "new", null), Stale);
    } finally { onTheWay = null; }
    assert.equal(read(file), "somebody else");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a write that fails leaves the file as it was", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The write of the new text fails, in the middle of the save.
    const fake = scratch("fake");
    write_(join(fake, "cat"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(fake, "cat"), 0o755);
    onTheWay = (args) => { if (args[0] === "done") path = `${fake}:${process.env.PATH}`; };
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /can't be written/);
    } finally { onTheWay = null; path = process.env.PATH; }
    assert.equal(read(file), "old");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a save that is cut short leaves the file as it was", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The machine goes away in the middle of the save.
    broken = new Set(["done"]);
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /went away/);
    } finally { broken = null; }
    assert.equal(read(file), "old");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the machine goes away for good: the file is as it was, and the next save writes it", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The machine goes away after the file was read, and stays away: the save cannot be
    // finished, and the file is not written.
    broken = new Set(["done", "drop"]);
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /went away/);
    } finally { broken = null; }
    assert.equal(read(file), "old");
    // What the save left behind is its own folder, and it is for nobody else to read.
    for (const name of leftovers(dir)) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o700);
    // The next save is not in the way of it, and writes the file.
    await write(file, null, "newer", "old");
    assert.equal(read(file), "newer");
  });

  it("a file whose name has spaces and a line break in it is written", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a file with spaces\nand a break.txt");
    write_(file, "old");
    await write(file, null, "new", "old");
    assert.equal(read(file), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file in a folder whose name ends with a line break is written", async () => {
    const dir = scratch("remote");
    // The name of the folder ends with a line break: the folder of the save is made beside the
    // file, and it has to be made in that folder, and not in another one.
    const sub = join(dir, "a folder with a break at the end\n");
    mkdirSync(sub);
    const file = join(sub, "a.txt");
    write_(file, "old");
    await write(file, null, "new", "old");
    assert.equal(read(file), "new");
    assert.deepEqual(leftovers(dir), []);
    assert.deepEqual(leftovers(sub), []);
  });

  it("a link that points at a name with a line break in it is written through", async () => {
    const dir = scratch("remote");
    const target = join(dir, "a file with a break\nin its name.txt");
    write_(target, "old");
    const link = join(dir, "a link.txt");
    symlinkSync(target, link);
    await write(link, null, "new", "old");
    assert.equal(read(target), "new");
    assert.ok(lstatSync(link).isSymbolicLink(), "the link is still a link");
  });

  it("a save that is cut off leaves nothing of itself beside the file", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    const id = "cutshort";
    // The copy of the file is slow, so the save is still running when it is cut off.
    const fake = scratch("fake");
    write_(join(fake, "cp"), "#!/bin/sh\nsleep 1\nexec /bin/cp \"$@\"\n");
    chmodSync(join(fake, "cp"), 0o755);
    const seen = sh(SCRIPT, ["look", file, id]);
    assert.equal(seen.code, 0);
    const side = seen.stdout.slice(0, seen.stdout.indexOf("\0"));
    assert.equal(sh(SCRIPT, ["part", file, id, side, "new", "1"]).code, 0);
    const child = spawn("sh", ["-c", SCRIPT, "sh", "done", file, id, side, "new", "0"], {
      env: { ...process.env, PATH: `${fake}:${process.env.PATH}` },
    });
    const ended = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    child.kill("SIGTERM");
    const code = await ended;
    assert.notEqual(code, 0);
    assert.equal(read(file), "old");
    assert.deepEqual(leftovers(dir), []);
  });

  it("two saves of the same file at once: one is written, the other is stale", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    const [one, two] = await Promise.allSettled([
      write(file, null, "one", "old"),
      write(file, null, "two", "old"),
    ]);
    const done = [one, two].filter((r) => r.status === "fulfilled");
    const stale = [one, two].filter((r) => r.status === "rejected");
    assert.equal(done.length, 1);
    assert.equal(stale.length, 1);
    assert.ok(stale[0].reason instanceof Stale);
    assert.deepEqual(leftovers(dir), []);
  });

  it("a link stays a link, and the file it points at is written", async () => {
    const dir = scratch("remote");
    const target = join(dir, "real.txt");
    const link = join(dir, "link.txt");
    write_(target, "old");
    symlinkSync("real.txt", link);
    await write(link, null, "new", "old");
    assert.equal(read(target), "new");
    assert.equal(lstatSync(link).isSymbolicLink(), true);
   assert.deepEqual(leftovers(dir), []);
  });

  it("text with characters outside the basic plane is written whole", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    const text = "before \u{1f600} after \u{1d11e} end";
    write_(file, "old");
    await write(file, null, text, "old");
    assert.equal(read(file), text);
    assert.deepEqual(leftovers(dir), []);
  });

  it("no piece of text ends between the two halves of a character", () => {
    const text = "a".repeat(29999) + "\u{1f600}" + "b";
    const parts = pieces(text);
    assert.equal(parts.join(""), text);
    for (const part of parts) {
      const last = part.charCodeAt(part.length - 1);
      assert.ok(!(last >= 0xd800 && last <= 0xdbff));
    }
  });

  it("the same text again leaves the file alone", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "same");
    const before = statSync(file).mtimeMs;
    await write(file, null, "same", "same");
    assert.equal(read(file), "same");
    assert.equal(statSync(file).mtimeMs, before);
    assert.deepEqual(leftovers(dir), []);
  });

  it("a link in place of the lock is not written through", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // Somebody put a link where the lock of the file goes: it is never opened, so the file it
    // points at is never written through, and the save is not made.
    const lockdir = join(locks, "herdr-locks");
    mkdirSync(lockdir, { recursive: true, mode: 0o700 });
    const victim = join(dir, "victim.txt");
    write_(victim, "keep me");
    symlinkSync(victim, join(lockdir, `herdr-${cksum(file)}.lock`));
    await assert.rejects(() => write(file, null, "new", "old"), /can't be written/);
    assert.equal(read(victim), "keep me");
    assert.equal(read(file), "old");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a folder that takes the name in between does not swallow the file", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The name is taken by a folder in between: the file is not left inside it, and the text is
    // not lost either -- it comes out under a name of its own, and the save says where it is.
    const fake = scratch("fake");
    write_(join(fake, "mv"), `#!/bin/sh
  home=$(dirname "$0")
  for a in "$@"; do last=$a; done
  if [ ! -e "$home/.used" ]; then
    touch "$home/.used"
    rm -f "$last"
    mkdir -p "$last"
  fi
  exec /bin/mv "$@"
  `);
    chmodSync(join(fake, "mv"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /now at/);
    } finally { path = process.env.PATH; }
    assert.deepEqual(readdirSync(join(dir, "a.txt")), []);
    assert.equal(read(join(dir, "a.txt.saved")), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  // A machine that has no flock: the lock cannot be taken, and the save is not made.
  const noFlock = () => {
    const fake = scratch("noflock");
    for (const tool of ["rm", "cat", "cp", "cmp", "mv", "ln", "mkdir", "chmod", "ls", "cut", "id", "cksum", "find", "sleep", "readlink", "sh", "rmdir", "mktemp", "dirname", "basename", "stat"]) {
      const where = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      symlinkSync(where, join(fake, tool));
    }
    return fake;
  };
  // The lock of a file, where the locks are kept.
  const lockOf = (file) => join(locks, "herdr-locks", `herdr-${cksum(file)}.lock`);

  // The folder that takes the name of the file: the file comes out of it under a name of its
  // own, and that name is one that is free.
  const folderTakesTheName = () => {
    const fake = scratch("fake");
    write_(join(fake, "mv"), `#!/bin/sh
  home=$(dirname "$0")
  for a in "$@"; do last=$a; done
  if [ ! -e "$home/.used" ]; then
    touch "$home/.used"
    rm -f "$last"
    mkdir -p "$last"
  fi
  exec /bin/mv "$@"
  `);
    chmodSync(join(fake, "mv"), 0o755);
    return fake;
  };

  it("the file comes out of the folder that took its name under a name that is free", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The name the file would come out to is taken: the file is not put under it, and comes
    // out under the next name that is free.
    write_(join(dir, "a.txt.saved"), "somebody else");
    path = `${folderTakesTheName()}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /now at/);
    } finally { path = process.env.PATH; }
    assert.equal(read(join(dir, "a.txt.saved")), "somebody else", "the name that was taken is not overwritten");
    assert.equal(read(join(dir, "a.txt.saved-1")), "new", "the file is under the next name that is free");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the name the file comes out to is a folder: the file does not go inside it", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The name the file would come out to is a folder: a file moved onto a folder goes inside
    // it, so that name is not used.
    mkdirSync(join(dir, "a.txt.saved"));
    path = `${folderTakesTheName()}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /now at/);
    } finally { path = process.env.PATH; }
    assert.deepEqual(readdirSync(join(dir, "a.txt.saved")), [], "nothing is put inside it");
    assert.equal(read(join(dir, "a.txt.saved-1")), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the name the file comes out to is taken in between: the file comes out under another one", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // Another program takes the name the file would come out to, in between the check and the
    // move: 'mv -n' moves nothing and says nothing, and the file is not lost.
    const fake = scratch("fake");
    write_(join(fake, "mv"), `#!/bin/sh
  home=$(dirname "$0")
  for a in "$@"; do last=$a; done
  n=$(cat "$home/.n" 2>/dev/null || echo 0)
  n=$((n + 1))
  echo "$n" > "$home/.n"
  if [ "$n" = 1 ]; then rm -f "$last"; mkdir -p "$last"; fi
  if [ "$n" = 2 ]; then : > "$last"; fi
  exec /bin/mv "$@"
  `);
    chmodSync(join(fake, "mv"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /now at/);
    } finally { path = process.env.PATH; }
    assert.equal(read(join(dir, "a.txt.saved")), "", "the name that was taken is not overwritten");
    assert.equal(read(join(dir, "a.txt.saved-1")), "new", "the file is under the next name that is free");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file that cannot come out of the folder that took its name is not thrown away", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // Every name the file could come out to is taken in between: the file stays where it is,
    // and that is said -- it is not thrown away with the folder of the save.
    const fake = scratch("fake");
    write_(join(fake, "mv"), `#!/bin/sh
  home=$(dirname "$0")
  for a in "$@"; do last=$a; done
  if [ ! -e "$home/.used" ]; then
    touch "$home/.used"
    rm -f "$last"
    mkdir -p "$last"
  fi
  [ ! -d "$last" ] && : > "$last"
  exec /bin/mv "$@"
  `);
    chmodSync(join(fake, "mv"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /now at/);
    } finally { path = process.env.PATH; }
    assert.equal(read(join(dir, "a.txt/stage")), "new", "the file is still there");
  });

  it("a folder that takes the name the file comes out to does not swallow the file", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The name the file comes out to is taken by a folder in between the check and the move:
    // the name is a name and not a folder, so the file is not put inside it -- it comes out
    // under the next name that is free, and the save says where it is.
    const fake = scratch("fake");
    write_(join(fake, "mv"), `#!/bin/sh
  home=$(dirname "$0")
  for a in "$@"; do last=$a; done
  n=$(cat "$home/.n" 2>/dev/null || echo 0)
  n=$((n + 1))
  echo "$n" > "$home/.n"
  # The first move is the one that gives the file its name: a folder takes it in between.
  if [ "$n" = 1 ]; then rm -f "$last"; mkdir -p "$last"; fi
  # The second move is the one that brings the file out of that folder: the name it would come
  # out to is taken by a folder in between.
  if [ "$n" = 2 ]; then mkdir -p "$last"; fi
  exec /bin/mv "$@"
  `);
    chmodSync(join(fake, "mv"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    let said = "", failed = false;
    try { await write(file, null, "new", "old"); }
    catch (e) { failed = true; said = String(e?.message ?? e); }
    finally { path = process.env.PATH; }
    assert.equal(failed, true, "the save should have failed");
    assert.match(said, /now at/, "the save says where the file is");
    // The folder that took the name holds nothing of ours.
    assert.deepEqual(readdirSync(join(dir, "a.txt.saved")), []);
    // And the file is where the save says it is.
    const where = said.match(/now at (.+)/)?.[1]?.trim();
    assert.ok(where, "the save says where the file is");
    assert.equal(read(where), "new");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the file is not written where there is no flock, and it says why", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // A machine without flock cannot take the lock that holds the file while it is written, so
    // the save is not made: there is no save without the lock.
    path = noFlock();
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /flock/);
    } finally { path = process.env.PATH; }
    assert.equal(read(file), "old");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the lock of a file is named after the file, not after the way it was spelled", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The same file, spelled in another way: a '..' in the path. The lock is the same one, so
    // that two spellings of one file cannot both write.
    const other = join(dir, "sub", "..", "a.txt");
    mkdirSync(join(dir, "sub"));
    await write(other, null, "new", "old");
    assert.equal(read(file), "new");
    assert.equal(existsSync(lockOf(file)), true, "the lock of the file is the one of its own name");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a file whose mode and owner cannot be kept is not written", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The copy that takes the place of the file cannot keep what the file had (a file of
    // another account, for instance): the save is not made, and a copy that changed them is not
    // used either.
    const fake = scratch("fake");
    write_(join(fake, "cp"), `#!/bin/sh
  home=$(dirname "$0")
  case " $* " in
    *"--preserve"*|*" -p "*) exit 1 ;;
  esac
  touch "$home/.plain"
  exec /bin/cp "$@"
  `);
    chmodSync(join(fake, "cp"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), /mode, the owner and the attributes/);
    } finally { path = process.env.PATH; }
    assert.equal(read(file), "old");
    assert.equal(existsSync(join(fake, ".plain")), false);
    assert.deepEqual(leftovers(dir), []);
  });

  it("the attributes of the file are kept", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // The extended attributes of a file (what a program is allowed to do, for one) are part of
    // the file: the copy that takes its place keeps them, or the save is not made.
    const set = spawnSync("sh", ["-c", 'setfattr -n user.herdr -v 1 "$1"', "sh", file], { encoding: "utf8" });
    if (set.status !== 0) return; // the machine has no setfattr: there is nothing to keep
    await write(file, null, "new", "old");
    const got = spawnSync("sh", ["-c", 'getfattr --only-values -n user.herdr "$1"', "sh", file], { encoding: "utf8" }).stdout.trim();
    assert.equal(got, "1");
    assert.deepEqual(leftovers(dir), []);
  });

  it("the files of a save are private, and their names are not ones that can be guessed", () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    const id = "guessable";
    const seen = sh(SCRIPT, ["look", file, id]);
    assert.equal(seen.code, 0);
    const side = seen.stdout.slice(0, seen.stdout.indexOf("\0"));
    // The folder of the save is ours alone, and what is in it is for nobody else to read.
    assert.equal(statSync(side).mode & 0o777, 0o700);
    assert.equal(statSync(join(side, "orig")).mode & 0o777, 0o600);
    // Its name is one that cannot be guessed: it is not the number of the save.
    assert.equal(side.includes(id), false);
    assert.equal(side.startsWith(join(dir, ".herdr-save-")), true);
    // The text of the save is private too.
    assert.equal(sh(SCRIPT, ["part", file, id, side, "new", "1"]).code, 0);
    assert.equal(statSync(join(side, "new")).mode & 0o777, 0o600);
    // Nothing of the save is left behind when it is dropped.
    assert.equal(sh(SCRIPT, ["drop", file, id, side]).code, 0);
    assert.equal(existsSync(side), false);
  });

  it("a link in place of the file of the save is not written through", () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    const id = "linked";
    const seen = sh(SCRIPT, ["look", file, id]);
    const side = seen.stdout.slice(0, seen.stdout.indexOf("\0"));
    // Somebody put a link where the text of the save goes: it is not written through, and the
    // save is not made.
    const victim = join(dir, "victim.txt");
    write_(victim, "keep me");
    symlinkSync(victim, join(side, "new"));
    const done = sh(SCRIPT, ["part", file, id, side, "new", "1"]);
    assert.notEqual(done.code, 0);
    assert.equal(read(victim), "keep me");
    sh(SCRIPT, ["drop", file, id, side]);
  });

  it("a link in place of the folder of the save is not used", () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    const id = "linkedfolder";
    // The folder of the save is a link: it is not used, and nothing is written through it.
    const other = scratch("other");
    const side = join(dir, ".herdr-save-linked");
    symlinkSync(other, side);
    const done = sh(SCRIPT, ["part", file, id, side, "new", "1"]);
    assert.notEqual(done.code, 0);
    assert.deepEqual(readdirSync(other), []);
  });

  it("a file that changes in the instant before the rename is not written over", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    write_(file, "old");
    // Another program writes the file in the instant between the check and the rename: the
    // save finds it changed and writes nothing, so the change of the other program stays.
    const fake = scratch("fake");
    write_(join(fake, "cat"), `#!/bin/sh
  for a in "$@"; do last=$a; done
  case "\${last##*/}" in
    new) printf 'somebody else' > "${file}" ;;
  esac
  exec /bin/cat "$@"
  `);
    chmodSync(join(fake, "cat"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", "old"), Stale);
    } finally { path = process.env.PATH; }
    assert.equal(read(file), "somebody else");
    assert.deepEqual(leftovers(dir), []);
  });

  it("a folder that takes the name of a file that was not there does not swallow it", async () => {
    const dir = scratch("remote");
    const file = join(dir, "a.txt");
    // The file is not there yet, and a folder takes the name in between: the link that claims
    // the name goes inside the folder, and comes out again -- nothing of ours is left there.
    const fake = scratch("fake");
    write_(join(fake, "ln"), `#!/bin/sh
  home=$(dirname "$0")
  if [ ! -e "$home/.used" ]; then
    touch "$home/.used"
    for a in "$@"; do last=$a; done
    mkdir -p "$last"
  fi
  exec /bin/ln "$@"
  `);
    chmodSync(join(fake, "ln"), 0o755);
    path = `${fake}:${process.env.PATH}`;
    try {
      await assert.rejects(() => write(file, null, "new", null), /now at/);
    } finally { path = process.env.PATH; }
    // The folder that took the name holds nothing of ours, and the text is not lost: it is
    // where the save says it is.
    assert.deepEqual(readdirSync(join(dir, "a.txt")), []);
    assert.equal(read(join(dir, "a.txt.saved")), "new");
    assert.deepEqual(leftovers(dir), []);
  });
});
}
