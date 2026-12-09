// A throwaway Git repository for the tests, and the exec the mods use to talk to it.
//
// Nothing here touches the repositories of the machine: every test makes its own folder in the
// temporary directory and removes it again. The exec is the one the mods call: the same shape,
// the same result, so a test can hand it to a mod as if it were Herdr's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function repo(t, name = "git-panel") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // The user's own Git configuration must not decide what the repository looks like.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const exec = (command, args, { cwd } = {}) => {
    // A test can take the checkout away: the command then runs somewhere that is still there.
    const where = cwd ?? (existsSync(root) ? root : tmpdir());
    const r = spawnSync(command, args, { cwd: where, env, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (...args) => {
    const r = exec("git", args);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  return { root, env, exec, git, put: (path, contents = "") => writeFileSync(join(root, path), contents) };
}
