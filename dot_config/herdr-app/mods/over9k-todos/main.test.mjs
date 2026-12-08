import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { view } from "../../../../docs/tests/mod-view.mjs";

const folder = new URL(".", import.meta.url).pathname;
const moduleURL = new URL("./main.js", import.meta.url);

function host(overrides = {}) {
  const notifications = [];
  const mod = view(moduleURL, {
    notify: (message) => notifications.push(message),
    agentName: () => "Agent",
    taskPrompt: () => "work",
    shared: () => null,
    home: () => "/home/test",
    sendToAgent: async () => ({ warning: null }),
    launchAgent: () => {},
    hc: async () => ({ code: 0 }),
    run: () => null,
    ...overrides,
  });
  return { mod, notifications };
}

test("a failed send shows an error and never a success notification", async () => {
  const { mod, notifications } = host({ sendToAgent: async () => { throw new Error("agent gone"); } });
  await mod.sendTo({ address: "t1" }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Could not send/);
  assert.doesNotMatch(notifications[0].title, /Sent to/);
});

test("a successful send reports success only after the helper returns", async () => {
  const { mod, notifications } = host();
  await mod.sendTo({ address: "t1" }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Sent to/);
});

test("a failed launch shows an error and never a success notification", async () => {
  const { mod, notifications } = host({ launchAgent: () => { throw new Error("space.new failed"); } });
  mod.hereFolder = "/work/repo";
  await mod.startAgent({ name: "Agent", run: ["agent"] }, { text: "task" });
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /Could not start/);
  assert.doesNotMatch(notifications[0].title, /Started/);
});

test("the app loads the panel", { skip: hasApp() ? false : "herdr-app is not installed" }, () => {
  const out = execFileSync("herdr-app", ["check", folder], { encoding: "utf8", stdio: "pipe" });
  assert.match(out, /check passed/);
});

function hasApp() {
  try {
    execFileSync("herdr-app", ["--version"], { stdio: "pipe" });
    return true;
  } catch { return false; }
}
