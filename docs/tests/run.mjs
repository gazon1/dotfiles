// The one command that runs the suite. It finds every committed *.test.mjs in the
// checkout and runs it with Node's built-in runner, so a test that is added is a test
// that runs, and a test that cannot be loaded fails the run instead of being skipped.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const skip = new Set([".git", "node_modules"]);
const files = [];
const walk = dir => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.name.endsWith(".test.mjs")) files.push(path);
  }
};
walk(root);
if (!files.length) {
  console.error("No *.test.mjs found: there is nothing to run.");
  process.exit(1);
}
const run = spawnSync(process.execPath, ["--test", ...files.sort()], { stdio: "inherit", cwd: root });
process.exit(run.status ?? 1);
