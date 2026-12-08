// The agent menu is drawn inside render(), and the app's own check does not
// reach that line: a name used where a value belongs - r.status instead of
// agent.status - took the whole menu down, and nothing said so. The elements
// here are a stand-in for the app's own: every name is a method that gives the
// element back, so a name used as a child is caught the way the app catches
// it - the name after it is not a function.
import test from "node:test";
import assert from "node:assert/strict";
import { view } from "../../../../docs/tests/mod-view.mjs";
import { takeDue } from "./date.js";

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

const viewTheme = {
  accent: "#accent", background: "#background", border: "#border", busy: "#busy",
  dim: "#dim", foreground: "#foreground", hover: "#hover", idle: "#idle", muted: "#muted",
  popover: "#popover", raised: "#raised", selected: "#selected", ansi1: "#ansi1",
};

function panel(overrides = {}) {
  return view(main, {
    div: () => element("div"), svg: () => element("svg"), image: () => element("image"),
    v_flex: () => element("v_flex"), h_flex: () => element("h_flex"),
    Input: { new: () => element("input") },
    InputState: { new: () => ({ value: () => "", on() {} }) },
    theme: () => viewTheme,
    appHome: () => "/home/test/.config/herdr-app",
    watchFolder: async () => {},
    knownAgents: async () => [],
    run: () => null,
    notify: () => {},
    hc: async () => ({ code: 0 }),
    agents: () => [],
    spaces: () => [],
    focused: () => ({}),
    shared: () => null,
    panes: () => [],
    checking: () => true,
    exec: async () => ({ code: 0, stdout: "" }),
    home: () => "/home/test",
    agentName: (agent) => agent?.name ?? "Agent",
    taskPrompt: () => "work",
    runningIn: async () => [],
    sendToAgent: async () => ({ warning: null }),
    launchAgent: () => {},
    takeDue,
    dueWords: () => "",
    doneWords: () => "",
    overdue: () => false,
    dateSuggestions: () => [],
    dueEditArgs: () => [],
    ...overrides,
  });
}

// The panel with one task of the current project, and the agent menu open.
function withTask(mod, running) {
  const identity = "git:identity", item = { id: "task1234", done: false, text: "a task", due: null, doneOn: null };
  mod.mode = "here";
  mod.here = { identity, slug: "repo", folder: "/work/repo", items: [item], rawHash: "hash" };
  mod.hereFolder = "/work/repo";
  mod.lists = { [identity]: mod.here };
  mod.runningAgents = running;
  mod.agentChoices = [];
  mod.sel = new Map();
  mod.anchor = null;
  mod.editing = null;
  mod.hover = null;
  mod.input = { value: () => "" };
  mod.editInput = { value: () => "" };
  mod.typed = "";
  mod.error = null;
  mod.hereError = null;
  mod.malformed = [];
  mod.startFor = mod.itemKey(identity, item.id);
  return mod;
}

function agent(address, status) {
  return { address, name: "Agent", status, program: { icon: "mods/over9k-todos/bot.svg" } };
}

test("the agent menu opens with one running agent", () => {
  const mod = withTask(panel(), [agent("t1", "busy")]);
  const tree = all(mod.render({ notify() {} }));
  assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "id" && args[0] === "starter-close")), "the menu is drawn");
  assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "id" && args[0] === "send-t1")), "the running agent is offered");
  assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "bg" && args[0] === viewTheme.busy)), "the status of the agent is drawn");
});

test("the agent menu opens with several running agents", () => {
  const mod = withTask(panel(), [agent("t1", "busy"), agent("t2", "idle")]);
  const tree = all(mod.render({ notify() {} }));
  for (const address of ["send-t1", "send-t2"]) {
    assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "id" && args[0] === address)), `${address} is offered`);
  }
  for (const color of [viewTheme.busy, viewTheme.idle]) {
    assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "bg" && args[0] === color)), "the status of every agent is drawn");
  }
});

test("an agent with an unknown status is drawn as idle", () => {
  const mod = withTask(panel(), [agent("t1", undefined)]);
  const tree = all(mod.render({ notify() {} }));
  assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "id" && args[0] === "send-t1")), "the running agent is offered");
  assert.ok(tree.some((node) => node.calls.some(([name, args]) => name === "bg" && args[0] === viewTheme.idle)), "an unknown status is the idle colour");
});
