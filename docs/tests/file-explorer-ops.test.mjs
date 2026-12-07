// The Explorer's file operations: what happens to a name that is taken, and what is left
// behind when a move is refused. The scripts are run as the app runs them.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { functionsFrom } from "./mod-view.mjs";
import { sh, scratch } from "./shell.mjs";

const OPS = new URL("../../dot_config/herdr-app/mods/file-explorer/ops.js", import.meta.url);
// The app home: the mod reads the scripts of its operations from it.
const APP = fileURLToPath(new URL("../../dot_config/herdr-app", import.meta.url));

// The scripts the mod ran, so that a test can run one of them with its own arguments, and
// the PATH the scripts are run with, so that a test can put something else in it.
let ran = [], path = process.env.PATH;
const host = {
  exec: (cmd, args) => {
    if (cmd !== "sh") return Promise.resolve({ code: 127, stdout: "", stderr: `${cmd} is not here` });
    ran.push(args);
    return Promise.resolve(sh(args[1], args.slice(3), { env: { ...process.env, PATH: path } }));
  },
  appHome: () => APP,
  readTextFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
  focused: () => null, panes: () => [], run: () => {}, shared: () => null, setShared: () => {},
  window: () => null,
};
const { perform } = functionsFrom(OPS, host, ["perform"]);

const read = (file) => readFileSync(file, "utf8");
const write = (file, text) => writeFileSync(file, text);
const moved = (dir, from, to, extra = {}) => perform({ op: "move", root: dir, on: null, from, to, ...extra });

test("a file is moved, and the name it had is free again", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "hello");
  const done = await moved(dir, "a.txt", "b.txt");
  assert.deepEqual({ ...done }, {});
  assert.equal(read(join(dir, "b.txt")), "hello");
  assert.equal(existsSync(join(dir, "a.txt")), false);
});

test("a name that is taken is not overwritten, and the file that was there stays", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  write(join(dir, "b.txt"), "OTHER");
  const done = await moved(dir, "a.txt", "b.txt");
  assert.match(done.error ?? "", /already exists/);
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.equal(read(join(dir, "b.txt")), "OTHER");
});

test("a name that appears between the check and the move is not overwritten", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // Another program takes the name at the very moment the move claims it: the link that
  // claims a name fails, and the move must not overwrite what is there.
  const fake = scratch("fake");
  write(join(fake, "ln"), `#!/bin/sh
for a in "$@"; do last=$a; done
printf OTHER > "$last" 2>/dev/null
exit 1
`);
  chmodSync(join(fake, "ln"), 0o755);
  path = `${fake}:${process.env.PATH}`;
  try { const done = await moved(dir, "a.txt", "b.txt"); assert.match(done.error ?? "", /already exists/); }
  finally { path = process.env.PATH; }
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.equal(read(join(dir, "b.txt")), "OTHER");
});

test("a folder that takes the name the file came from does not swallow the file", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // The name the file came from is taken by a folder in between: a file moved onto a folder
  // goes inside it, and that is not a rollback. The file comes out of it, and where it is
  // left is said.
  const fake = scratch("fake");
  write(join(fake, "ln"), "#!/bin/sh\nexit 1\n");
  write(join(fake, "mv"), `#!/bin/sh
home=$(dirname "$0")
for a in "$@"; do last=$a; done
n=$(cat "$home/.n" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$home/.n"
case "$n" in
  2) mkdir -p "$last" ;;
  4) mkdir -p "$last" ;;
esac
exec /bin/mv "$@"
`);
  chmodSync(join(fake, "ln"), 0o755);
  chmodSync(join(fake, "mv"), 0o755);
  path = `${fake}:${process.env.PATH}`;
  let done;
  try { done = await moved(dir, "a.txt", "b.txt"); }
  finally { path = process.env.PATH; }
  assert.match(done.error ?? "", /now at/, "the move says where the file is");
  // Nothing of ours is left inside the folder that took the name it came from.
  assert.deepEqual(readdirSync(join(dir, "a.txt")), []);
  assert.deepEqual(readdirSync(join(dir, "b.txt")), []);
  // And the text is not lost: it is where the move says it is.
  const where = done.error?.match(/now at (.+)/)?.[1]?.trim();
  assert.ok(where, "the move says where the file is");
  assert.equal(read(where), "SOURCE");
});

test("a change of case is a move, and the file keeps its place", async () => {
  const dir = scratch("explorer");
  write(join(dir, "A.txt"), "hello");
  const done = await moved(dir, "A.txt", "a.txt");
  assert.deepEqual({ ...done }, {});
  assert.equal(read(join(dir, "a.txt")), "hello");
  assert.equal(existsSync(join(dir, "A.txt")), false);
});

test("a folder that takes the name in between leaves the file where it was", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // The link that claims the name cannot be made, and the folder that takes the name appears
  // while the file is moved: the file is put back where it came from, not left inside it.
  const fake = scratch("fake");
  write(join(fake, "ln"), "#!/bin/sh\nexit 1\n");
  write(join(fake, "mv"), `#!/bin/sh
home=$(dirname "$0")
if [ ! -e "$home/.used" ]; then
  touch "$home/.used"
  for a in "$@"; do last=$a; done
  mkdir -p "$last"
fi
exec /bin/mv "$@"
`);
  chmodSync(join(fake, "ln"), 0o755);
  chmodSync(join(fake, "mv"), 0o755);
  path = `${fake}:${process.env.PATH}`;
  try { const done = await moved(dir, "a.txt", "b.txt"); assert.match(done.error ?? "", /could not be moved/); }
  finally { path = process.env.PATH; }
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.equal(existsSync(join(dir, "b.txt", "a.txt")), false);
});

test("a folder that takes the name in between does not swallow the file", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // A folder takes the name at the very moment the link claims it: the link goes inside the
  // folder, and comes out again -- the file is not left there, and the name is not ours.
  const fake = scratch("fake");
  write(join(fake, "ln"), `#!/bin/sh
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
  try { const done = await moved(dir, "a.txt", "b.txt"); assert.match(done.error ?? "", /already exists/); }
  finally { path = process.env.PATH; }
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.deepEqual(readdirSync(join(dir, "b.txt")), []);
});

test("a change of case on a disk that ignores case keeps the file", async () => {
  // Where names ignore case, the target name is the file's own name in another spelling:
  // the file is moved aside and linked to its own name, so the name is claimed there too.
  const dir = scratch("explorer");
  await moved(dir, "a.txt", "b.txt");
  const script = ran.at(-1)[1];
  write(join(dir, "a.txt"), "hello");
  const done = sh(script, [join(dir, "a.txt"), join(dir, "a.txt"), "case"]);
  assert.equal(done.code, 0);
  assert.equal(read(join(dir, "a.txt")), "hello");
  assert.deepEqual(readdirSync(dir), ["a.txt"]);
});

test("a folder that takes the name in between does not swallow a change of case", async () => {
  // Where names ignore case, the old name and the new one are the same name: the file is moved
  // aside first, and a folder that takes the name in between takes both. The file comes out of
  // it, into a folder of its own, and says where it is: it is never left inside the folder.
  const dir = scratch("explorer");
  await moved(dir, "a.txt", "b.txt");
  const script = ran.at(-1)[1];
  write(join(dir, "a.txt"), "hello");
  const fake = scratch("fake");
  write(join(fake, "mv"), `#!/bin/sh
home=$(dirname "$0")
[ "$1" = "--" ] && shift
if [ ! -e "$home/.used" ]; then
  touch "$home/.used"
  /bin/mv "$@"
  mkdir -p "$1"
  exit 0
fi
exec /bin/mv "$@"
`);
  chmodSync(join(fake, "mv"), 0o755);
  let done;
  done = sh(script, [join(dir, "a.txt"), join(dir, "a.txt"), "case"], { env: { ...process.env, PATH: `${fake}:${process.env.PATH}` } });
  assert.equal(done.code, 19);
  assert.match(done.stderr, /now at/);
  // The folder that took the name holds nothing of ours.
  assert.deepEqual(readdirSync(join(dir, "a.txt")), []);
  // The text is not lost: it is where the move says it is.
  const where = done.stderr.match(/now at (.+)/)?.[1]?.trim();
  assert.ok(where, "the move says where the file is");
  assert.equal(read(where), "hello");
});

test("a folder that takes the name in between does not swallow the folder", async () => {
  // A folder cannot be linked, so it is moved aside under a name of its own and that name is
  // claimed. A folder that takes the name in between takes the moved folder with it: the
  // move fails, the folder comes out again and goes back where it came from, and nothing of
  // ours is left inside it.
  const dir = scratch("explorer");
  mkdirSync(join(dir, "one"));
  write(join(dir, "one", "f.txt"), "x");
  const fake = scratch("fake");
  write(join(fake, "mv"), `#!/bin/sh
for a in "$@"; do last=$a; done
if [ "$last" = "${join(dir, "two")}" ]; then mkdir -p "$last"; fi
exec /bin/mv "$@"
`);
  chmodSync(join(fake, "mv"), 0o755);
  path = `${fake}:${process.env.PATH}`;
  let done;
  try { done = await moved(dir, "one", "two"); }
  finally { path = process.env.PATH; }
  assert.match(done.error ?? "", /already exists/);
  // The folder is where it was, with what is in it.
  assert.equal(read(join(dir, "one", "f.txt")), "x");
  // The folder that took the name holds nothing of ours.
  assert.deepEqual(readdirSync(join(dir, "two")), []);
  // Nothing is left behind.
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr-move-")), []);
});

test("a file that takes the name in between does not swallow the file", async () => {
  // The same, for a file that cannot be linked (another disk): the file comes out of the
  // folder that took its name and goes back where it came from.
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  const fake = scratch("fake");
  write(join(fake, "ln"), "#!/bin/sh\nexit 1\n");
  write(join(fake, "mv"), `#!/bin/sh
for a in "$@"; do last=$a; done
if [ "$last" = "${join(dir, "b.txt")}" ]; then mkdir -p "$last"; fi
exec /bin/mv "$@"
`);
  chmodSync(join(fake, "ln"), 0o755);
  chmodSync(join(fake, "mv"), 0o755);
  path = `${fake}:${process.env.PATH}`;
  let done;
  try { done = await moved(dir, "a.txt", "b.txt"); }
  finally { path = process.env.PATH; }
  assert.match(done.error ?? "", /already exists/);
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.deepEqual(readdirSync(join(dir, "b.txt")), []);
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr-move-")), []);
});

test("a folder is moved, and what is in it goes with it", async () => {
  const dir = scratch("explorer");
  mkdirSync(join(dir, "one"));
  write(join(dir, "one", "f.txt"), "x");
  const done = await moved(dir, "one", "two");
  assert.deepEqual({ ...done }, {});
  assert.equal(read(join(dir, "two", "f.txt")), "x");
  assert.equal(existsSync(join(dir, "one")), false);
});

test("a link is moved as a link", async () => {
  const dir = scratch("explorer");
  write(join(dir, "real.txt"), "x");
  symlinkSync("real.txt", join(dir, "link.txt"));
  const done = await moved(dir, "link.txt", "moved.txt");
  assert.deepEqual({ ...done }, {});
  assert.equal(readlinkSync(join(dir, "moved.txt")), "real.txt");
});

test("the mode of a file is kept when it is moved", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.sh"), "#!/bin/sh\n");
  chmodSync(join(dir, "a.sh"), 0o750);
  await moved(dir, "a.sh", "b.sh");
  assert.equal(statSync(join(dir, "b.sh")).mode & 0o777, 0o750);
});

test("an undo does not overwrite a file that was made after the move", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  await moved(dir, "a.txt", "b.txt");
  // Something else takes the name the file was moved from.
  write(join(dir, "a.txt"), "OTHER");
  const done = await moved(dir, "b.txt", "a.txt", { undo: true });
  assert.match(done.error ?? "", /already exists/);
  assert.equal(read(join(dir, "a.txt")), "OTHER");
  assert.equal(read(join(dir, "b.txt")), "SOURCE");
});

// A fake program: a shell script that is put in the PATH of the scripts.
const fake = (dir, name, lines) => {
  write(join(dir, name), lines.join("\n") + "\n");
  chmodSync(join(dir, name), 0o755);
};

test("a copy is made, under a name of its own", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "hello");
  const done = await perform({ op: "copy", root: dir, on: null, from: "a.txt", dir: false });
  assert.equal(done.name, "a copy.txt");
  assert.equal(read(join(dir, "a copy.txt")), "hello");
  assert.equal(read(join(dir, "a.txt")), "hello");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a name that is taken in between is not overwritten", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // Another program takes the name of the copy at the very moment the copy claims it: the
  // link that claims a name fails, and the copy goes under the next name.
  const tools = scratch("fake");
  fake(tools, "ln", [
    "#!/bin/sh",
    'home=$(dirname "$0")',
    'for a in "$@"; do last=$a; done',
    'if [ ! -e "$home/.used" ]; then',
    '  touch "$home/.used"',
    '  printf OTHER > "$last"',
    "  exit 1",
    "fi",
    'exec /bin/ln "$@"',
  ]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await perform({ op: "copy", root: dir, on: null, from: "a.txt", dir: false }); }
  finally { path = process.env.PATH; }
  assert.equal(done.name, "a copy 2.txt");
  assert.equal(read(join(dir, "a copy.txt")), "OTHER");
  assert.equal(read(join(dir, "a copy 2.txt")), "SOURCE");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a link that takes the name in between is not written through", async () => {
  const dir = scratch("explorer");
  const outside = scratch("outside");
  const secret = join(outside, "secret.txt");
  write(secret, "SECRET");
  write(join(dir, "a.txt"), "SOURCE");
  // Another program puts a link where the copy is to be, in the instant between the copy of
  // the file and the claim of the name. The file the link points at is not the copy's, and
  // the link is not ours to take away.
  const tools = scratch("fake");
  fake(tools, "ln", [
    "#!/bin/sh",
    'home=$(dirname "$0")',
    'for a in "$@"; do last=$a; done',
    'if [ ! -e "$home/.used" ]; then',
    '  touch "$home/.used"',
    `  /bin/ln -s "${secret}" "$last"`,
    "  exit 1",
    "fi",
    'exec /bin/ln "$@"',
  ]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await perform({ op: "copy", root: dir, on: null, from: "a.txt", dir: false }); }
  finally { path = process.env.PATH; }
  assert.equal(done.name, "a copy 2.txt");
  // The file the link points at is not written, and the link is left as it was found.
  assert.equal(read(secret), "SECRET");
  assert.equal(readlinkSync(join(dir, "a copy.txt")), secret);
  assert.equal(read(join(dir, "a copy 2.txt")), "SOURCE");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a move does not write through a link that takes the name in between", async () => {
  const dir = scratch("explorer");
  const outside = scratch("outside");
  const secret = join(outside, "secret.txt");
  write(secret, "SECRET");
  write(join(dir, "a.txt"), "SOURCE");
  // Another program puts a link where the file is to be moved, in the instant between the
  // claim of the name and the move. The file the link points at is not ours, and the link
  // is not ours to take away: the move goes back where it came from.
  const tools = scratch("fake");
  fake(tools, "ln", [
    "#!/bin/sh",
    'home=$(dirname "$0")',
    'for a in "$@"; do last=$a; done',
    'if [ ! -e "$home/.used" ]; then',
    '  touch "$home/.used"',
    `  /bin/ln -s "${secret}" "$last"`,
    "  exit 1",
    "fi",
    'exec /bin/ln "$@"',
  ]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await moved(dir, "a.txt", "b.txt"); }
  finally { path = process.env.PATH; }
  assert.match(done.error ?? "", /already exists/);
  assert.equal(read(secret), "SECRET");
  assert.equal(readlinkSync(join(dir, "b.txt")), secret);
  assert.equal(read(join(dir, "a.txt")), "SOURCE");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a folder that takes the name in between does not swallow the copy", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "SOURCE");
  // A folder takes the name of the copy: the link that claims the name goes inside it, and
  // comes out again -- nothing of ours is left there, and the copy is not lost.
  const tools = scratch("fake");
  fake(tools, "ln", [
    "#!/bin/sh",
    'home=$(dirname "$0")',
    'for a in "$@"; do last=$a; done',
    'if [ ! -e "$home/.used" ]; then',
    '  touch "$home/.used"',
    '  mkdir -p "$last"',
    "fi",
    'exec /bin/ln "$@"',
  ]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await perform({ op: "copy", root: dir, on: null, from: "a.txt", dir: false }); }
  finally { path = process.env.PATH; }
  assert.equal(done.name, "a copy 2.txt");
  assert.deepEqual(readdirSync(join(dir, "a copy.txt")), []);
  assert.equal(read(join(dir, "a copy 2.txt")), "SOURCE");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a copy that fails leaves nothing behind", async () => {
  const dir = scratch("explorer");
  write(join(dir, "a.txt"), "hello");
  // The copy itself fails: nothing of it is left in the folder.
  const tools = scratch("fake");
  fake(tools, "cp", ["#!/bin/sh", "exit 1"]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await perform({ op: "copy", root: dir, on: null, from: "a.txt", dir: false }); }
  finally { path = process.env.PATH; }
  assert.match(done.error ?? "", /could not be copied/);
  assert.equal(read(join(dir, "a.txt")), "hello");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a folder is copied, with what is in it", async () => {
  const dir = scratch("explorer");
  mkdirSync(join(dir, "one"));
  write(join(dir, "one", "f.txt"), "x");
  const done = await perform({ op: "copy", root: dir, on: null, from: "one", dir: true });
  assert.equal(done.name, "one copy");
  assert.equal(read(join(dir, "one copy", "f.txt")), "x");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a folder that takes the name in between does not swallow a copied folder", async () => {
  const dir = scratch("explorer");
  mkdirSync(join(dir, "one"));
  write(join(dir, "one", "f.txt"), "x");
  // A folder takes the name of the copied folder: the copy goes inside it, comes out again,
  // and the copy is made under the next name.
  const tools = scratch("fake");
  fake(tools, "mv", [
    "#!/bin/sh",
    'home=$(dirname "$0")',
    'for a in "$@"; do last=$a; done',
    'if [ ! -e "$home/.used" ]; then',
    '  touch "$home/.used"',
    '  mkdir -p "$last"',
    "fi",
    'exec /bin/mv "$@"',
  ]);
  path = tools + ":" + process.env.PATH;
  let done;
  try { done = await perform({ op: "copy", root: dir, on: null, from: "one", dir: true }); }
  finally { path = process.env.PATH; }
  assert.equal(done.name, "one copy 2");
  assert.deepEqual(readdirSync(join(dir, "one copy")), []);
  assert.equal(read(join(dir, "one copy 2", "f.txt")), "x");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

test("a folder is not copied into itself", async () => {
  const dir = scratch("explorer");
  mkdirSync(join(dir, "one", "inner"), { recursive: true });
  await perform({ op: "copy", root: dir, on: null, from: "one", dir: true });
  const script = ran.at(-1)[1];
  const into = sh(script, [join(dir, "one"), join(dir, "one", "inner"), "one", "", "1"]);
  assert.equal(into.code, 22);
});

test("a file whose name has spaces and a line break in it is moved and copied", async () => {
  const dir = scratch("explorer");
  const name = "a file with spaces\nand a break.txt";
  write(join(dir, name), "hello");
  const done = await moved(dir, name, "b.txt");
  assert.deepEqual({ ...done }, {});
  assert.equal(read(join(dir, "b.txt")), "hello");
  const copy = await perform({ op: "copy", root: dir, on: null, from: "b.txt", dir: false });
  assert.equal(copy.name, "b copy.txt");
  assert.equal(read(join(dir, "b copy.txt")), "hello");
  assert.deepEqual(readdirSync(dir).filter(n => n.startsWith(".herdr")), []);
});

// Another disk: a move to it cannot be a link, and it makes a copy of the file, with a number
// of its own. The tests of it need two disks: /tmp and /dev/shm are two on this machine.
const diskOf = (dir) => statSync(dir).dev;
const otherDisk = () => {
  const one = "/dev/shm";
  if (!existsSync(one)) return null;
  return diskOf(one) !== diskOf("/tmp") ? one : null;
};

test("a file moved to another disk is moved whole", async () => {
  const disk = otherDisk();
  if (!disk) return; // this machine has one disk only
  const from = join(disk, `herdr-xdev-${process.pid}`);
  const to = scratch("explorer");
  mkdirSync(from, { recursive: true });
  write(join(from, "a.txt"), "SOURCE");
  await moved(to, "b.txt", "c.txt");
  const script = ran.at(-1)[1];
  // The move is a copy on another disk: the file is whole, and it is where it was to go.
  const done = sh(script, [join(from, "a.txt"), join(to, "b.txt")]);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(read(join(to, "b.txt")), "SOURCE");
  assert.equal(existsSync(join(from, "a.txt")), false);
  assert.deepEqual(readdirSync(to).filter(n => n.startsWith(".herdr-move-")), []);
});

test("a move to another disk that is refused puts the file back where it came from", async () => {
  const disk = otherDisk();
  if (!disk) return; // this machine has one disk only
  const from = join(disk, `herdr-xdev-${process.pid}`);
  const to = scratch("explorer");
  mkdirSync(from, { recursive: true });
  const src = join(from, "a.txt");
  write(src, "SOURCE");
  await moved(to, "b.txt", "c.txt");
  const script = ran.at(-1)[1];
  // Another program takes the name the file is to go to, in between: the file goes back where it
  // came from, and nothing of the move is left behind. The file is a copy on another disk now,
  // and a copy has a number of its own: the move must know that it is still its own file.
  const tools = scratch("fake");
  fake(tools, "mv", [
    "#!/bin/sh",
    'for a in "$@"; do last=$a; done',
    `if [ "$last" = "${join(to, "b.txt")}" ]; then printf OTHER > "$last"; fi`,
    'exec /bin/mv "$@"',
  ]);
  const done = sh(script, [src, join(to, "b.txt")], { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` } });
  assert.notEqual(done.code, 0, "the move is refused");
  assert.equal(read(src), "SOURCE", "the file is back where it came from");
  assert.equal(read(join(to, "b.txt")), "OTHER", "the file that was there is not overwritten");
  assert.deepEqual(readdirSync(to).filter(n => n.startsWith(".herdr-move-")), [], "nothing of the move is left behind");
});

test("a folder that takes the name on another disk does not swallow the file", async () => {
  const disk = otherDisk();
  if (!disk) return; // this machine has one disk only
  const from = join(disk, `herdr-xdev-${process.pid}`);
  const to = scratch("explorer");
  mkdirSync(from, { recursive: true });
  const src = join(from, "a.txt");
  write(src, "SOURCE");
  await moved(to, "b.txt", "c.txt");
  const script = ran.at(-1)[1];
  // A folder takes the name the file is to go to, and the name it came from, in between: the
  // file cannot go back where it came from, and it is not left inside the folder that took its
  // name. It is left where it is, and where it is, is said.
  const tools = scratch("fake");
  fake(tools, "mv", [
    "#!/bin/sh",
    'for a in "$@"; do last=$a; done',
    `if [ "$last" = "${join(to, "b.txt")}" ] || [ "$last" = "${src}" ]; then mkdir -p "$last"; fi`,
    'exec /bin/mv "$@"',
  ]);
  const done = sh(script, [src, join(to, "b.txt")], { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` } });
  assert.equal(done.code, 19, done.stderr);
  assert.match(done.stderr, /now at/, "the move says where the file is");
  // The folder that took the name holds nothing of ours.
  assert.deepEqual(readdirSync(join(to, "b.txt")), []);
  // And the file is where the move says it is.
  const where = done.stderr.match(/now at (.+)/)?.[1]?.trim();
  assert.ok(where, "the move says where the file is");
  assert.equal(read(where), "SOURCE");
});
