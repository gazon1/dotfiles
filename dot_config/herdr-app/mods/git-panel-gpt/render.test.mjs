// The panel is built in the app, and the app's own check does not reach every
// branch of it: a pull request with conflicts is drawn by a line of code that
// nothing else runs. A name used where a method belongs - `.flex_none`
// instead of `.flex_none()` - took the whole panel down once, and nothing said
// so. The elements here are a stand-in for the app's own: every name is a
// method that gives the element back, so a name used as a child is caught the
// way the app catches it - the name after it is not a function.
import test from "node:test";
import assert from "node:assert/strict";
import { view } from "../../../../docs/tests/mod-view.mjs";

const main = new URL("./main.js", import.meta.url);

// One element: the calls made on it and the children given to it.
function element(tag) {
  const node = { tag, calls: [], kids: [] };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop === "tag" || prop === "calls" || prop === "kids") return target[prop];
      if (prop === Symbol.toPrimitive) return () => target.tag;
      // A promise is asked for a `then` first: an element is not one.
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return (...args) => {
        target.calls.push([prop, args]);
        if (prop === "child") target.kids.push(...args);
        if (prop === "children") target.kids.push(...args.flat());
        // A branch is drawn only when it is wanted, as in the app.
        if (prop === "when" && args[0]) args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
}

// Every element of a tree, the root first.
function all(node, out = []) {
  out.push(node);
  // A child can be a text, and a text has no children of its own.
  for (const kid of node.kids) if (kid && Array.isArray(kid.kids)) all(kid, out);
  return out;
}

// The panel, with nothing of GitHub in it: the pull request is given to it.
function panel() {
  return view(main, {
    div: () => element("div"), svg: () => element("svg"),
    v_flex: () => element("v_flex"), h_flex: () => element("h_flex"),
    hub: { tally: (jobs) => ({ pass: 0, running: 0, fail: 0, other: 0, jobs }) },
  });
}

const theme = { hover: "#1", border: "#2", dim: "#3", muted: "#4", foreground: "#5", ansi1: "#6", ansi2: "#7", ansi3: "#8", blocked: "#9" };
const pr = { number: 25, url: "https://github.com/o/r/pull/25", title: "a pull request", conflict: false, jobs: [] };

test("the pull request of the branch is drawn", () => {
  const tree = all(panel().prLine(theme, pr));
  const head = tree.find((n) => n.calls.some(([name]) => name === "id") && n.kids.some((k) => k.calls.some(([name, args]) => name === "child" && String(args[0]) === "#25")));
  assert.ok(head, "the number of the pull request is drawn");
});

test("a pull request with conflicts says so", () => {
  const tree = all(panel().prLine(theme, { ...pr, conflict: true }));
  const badge = tree.find((n) => n.calls.some(([name, args]) => name === "id" && args[0] === "git-pr-conflict"));
  assert.ok(badge, "the badge of the conflict is drawn");
  assert.ok(badge.calls.some(([name, args]) => name === "px" && args[0] === 5), "the badge is padded, as it is in the app");
});

test("a pull request without conflicts has no badge of a conflict", () => {
  const tree = all(panel().prLine(theme, pr));
  assert.equal(tree.some((n) => n.calls.some(([name, args]) => name === "id" && args[0] === "git-pr-conflict")), false);
});

test("the checks of a pull request are drawn", () => {
  const mod = panel();
  mod.checksOpen = true;
  const tree = all(mod.prLine(theme, { ...pr, jobs: [{ state: "fail", name: "build", url: "https://example.com/run", ms: 900 }] }));
  assert.ok(tree.some((n) => n.kids.some((k) => typeof k === "string" && k.includes("build"))), "the check is drawn");
});
