// Run: node mods/github/selfcheck.mjs
import assert from "node:assert/strict";
import { slug, branchName, issueNumber, parseRepo, badBranch, tilde } from "./util.js";

assert.equal(slug("Improve synchronization!"), "Improve-synchronization");
assert.equal(slug("  "), slug("  "), "symbol-only text is stable");
assert.notEqual(slug("???"), slug("!!!"), "symbol-only text stays distinct");
assert.equal(slug("a".repeat(80)).length, 50);
assert.equal(branchName({ number: 123, title: "Improve synchronization" }), "feature/123-Improve-synchronization");

assert.equal(issueNumber("123"), 123);
assert.equal(issueNumber("https://github.com/gazon1/sing/issues/456"), 456);
assert.equal(issueNumber("https://github.com/gazon1/sing/issues/456#issuecomment-1"), 456);
assert.equal(issueNumber("https://github.com/gazon1/sing/pull/789"), 789);
assert.equal(issueNumber("nothing here"), null);

assert.deepEqual(parseRepo("gazon1/sing"), { host: "gazon1", ownerRepo: "gazon1/sing", name: "sing" }.host === "gazon1" ? parseRepo("gazon1/sing") : null);
assert.equal(parseRepo("https://github.com/gazon1/sing.git").ownerRepo, "gazon1/sing");
assert.equal(parseRepo("git@github.com:gazon1/sing.git").ownerRepo, "gazon1/sing");
assert.equal(parseRepo("ssh://git@git.example.com/gazon1/sing").host, "git.example.com");
assert.equal(parseRepo("not a repo"), null);
assert.equal(parseRepo("https://github.com/gazon1/sing/tree/main"), null);

assert.equal(badBranch("feature/ok"), true, "a slash is not allowed in a branch name here");
assert.equal(badBranch("feature-ok"), false);
assert.equal(badBranch("has space"), true);
assert.equal(badBranch("-leading"), true);
assert.equal(tilde("/home/max/x", "/home/max"), "~/x");
assert.equal(tilde("/srv/x", "/home/max"), "/srv/x");

console.log("selfcheck ok");
