// The package manager's promise: a mod that does not pass `herdr-app check` leaves the files
// that were there before. The checker itself is stubbed out: what matters here is the manager's
// promise, not the app's checker.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { scratch } from "./shell.mjs";

const PKG = new URL("../../dot_config/herdr-app/mods/pkg/pkg.py", import.meta.url).pathname;
const python = spawnSync("python3", ["--version"]).status === 0;

// What the manager does when the check fails: the new files are written into a copy of the mod,
// the copy is checked, and only a passing one is put in the mod's place.
const PY = `
import importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location("pkg", sys.argv[1])
pkg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pkg)
home = pkg.Home(sys.argv[2])
home.check = lambda path: (False, "the checker says no")
dest = home.path("mod", "demo")
os.makedirs(dest, exist_ok=True)
open(os.path.join(dest, "main.js"), "w").write("old")
ok, out = pkg.apply_files(home, "mod", "demo", {"main.js": b"new", "extra.js": b"new file"})
print(json.dumps({
  "ok": ok,
  "out": out,
  "files": sorted(os.listdir(dest)),
  "main": open(os.path.join(dest, "main.js")).read(),
  "stage": os.path.exists(os.path.join(home.data, "stage", "demo")),
}))
`;

test("a mod that does not pass the check leaves the files that were there", { skip: python ? false : "no python3" }, () => {
  const home = scratch("pkg");
  const done = spawnSync("python3", ["-c", PY, PKG, home], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(done.stdout);
  assert.equal(result.ok, false);
  assert.equal(result.out, "the checker says no");
  // The files that were there are the files that are there, and the new one is not there.
  assert.deepEqual(result.files, ["main.js"]);
  assert.equal(result.main, "old");
  // Nothing of the attempt is left behind.
  assert.equal(result.stage, false);
});
