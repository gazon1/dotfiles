// Running the shell scripts the mods run, the way Herdr runs them: `sh -c <script> <name>
// <args>`, so $1 is the first argument after the name. Herdr's `exec` answers with the
// exit code, what was written out and what was written to the error.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

export function sh(script, args = [], opts = {}) {
  const done = spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8", ...opts });
  if (done.error) return { code: 127, stdout: "", stderr: String(done.error.message) };
  return { code: done.status ?? 0, stdout: done.stdout ?? "", stderr: done.stderr ?? "" };
}

// A folder of its own, to work in. Nothing outside it is touched.
export const scratch = (name) => mkdtempSync(`${tmpdir()}/${name}-`);
