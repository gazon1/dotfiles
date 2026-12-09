
// The view of the block is built in the app, not here: the real test of it is
// the app's own check, which loads the mod, runs its init and renders it. A
// method used where a child belongs - `.flex_shrink_0` instead of
// `.flex_shrink_0()` - is what took the whole sidebar down once, and the
// check says so. Layout and state transitions need the manual window smoke
// test in docs/herdr.md.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const folder = new URL(".", import.meta.url).pathname;

// The app is not everywhere: where it is not, there is nothing to check.
function hasApp() {
  try {
    execFileSync("herdr-app", ["--version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

test("the app loads the block and renders it", { skip: hasApp() ? false : "herdr-app is not installed" }, () => {
  const out = execFileSync("herdr-app", ["check", folder], { encoding: "utf8", stdio: "pipe" });
  assert.match(out, /check passed/);
});
