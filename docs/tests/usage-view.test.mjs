// The Usage block of the sidebar: the height it asks the layout for, in the
// full sidebar and on its rail. The block measures itself, so its height is
// the state of the window and not a number in the layout file.
import test from "node:test";
import assert from "node:assert/strict";
import { events, view } from "./mod-view.mjs";
import { failure, fetchCommandCode, fetchMinimax, merge } from "../../dot_config/herdr-app/mods/over9k-usage/providers.js";
import { CELL, LIMIT, ROW, headline, height, left, reason, row, state } from "../../dot_config/herdr-app/mods/over9k-usage/display.js";

const source = new URL("../../dot_config/herdr-app/mods/over9k-usage/main.js", import.meta.url);

// A drawn element without a screen: every method gives the element back, and
// the size it reports is the one the test says.
const fake = () => {
  const target = { on_change: null };
  const proxy = new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      return (...args) => {
        if (prop === "on_size_change") t.on_change = args[0];
        return proxy;
      };
    },
  });
  return proxy;
};

// The block of the layout: the sidebar, and the usage block inside it.
const layoutOf = sidebarPx => ({
  id: "sidebar",
  size: { px: sidebarPx },
  children: [{ id: "usage", content: { mod: "over9k-usage" } }],
});

// The block, with the numbers a provider gave.
const block = (opts = {}) => {
  const calls = [];
  const env = { layout: layoutOf(opts.sidebarPx ?? 268), zoom: opts.zoom ?? 1 };
  const host = {
    View: class {},
    div: () => fake(),
    svg: () => fake(),
    v_flex: () => fake(),
    h_flex: () => fake(),
    // The block does not poll in a test: the test drives it.
    checking: () => true,
    exec: async () => ({ code: 0, stdout: "" }),
    layout: () => env.layout,
    run: (cmd, args) => calls.push([cmd, args]),
    setShared: () => {},
    settings: () => ({ zoom: env.zoom }),
    shared: () => undefined,
    theme: () => ({ chrome: "#1", border: "#2", muted: "#3", dim: "#4", accent: "#5", raised: "#6", hover: "#7" }),
    window: () => ({ visible: true }),
    failure, fetchCommandCode, fetchMinimax, merge,
    CELL, LIMIT, ROW, headline, height, left, reason, row, state,
  };
  const v = view(source, host);
  const { cx } = events();
  v.init({}, cx);
  const now = Date.now() + 3600_000;
  v.results = [
    { provider: "minimax", status: "ok", reason: null, updatedAt: Date.now(), limits: [{ label: "5h", usedPercent: 40, resetAt: now }] },
    { provider: "commandcode", status: "ok", reason: null, updatedAt: Date.now(), limits: [{ label: "30d", usedPercent: 10, resetAt: now }] },
  ];
  v.open = new Set();
  v.width = opts.width ?? env.layout.size.px;
  v.rail = false;
  return { v, cx, calls, env };
};

// The size the block asked the layout for.
const resizes = calls => calls.filter(c => c[0] === "layout.resize" && c[1]?.id === "usage").map(c => c[1].px);

test("the block asks for the height of its rows", () => {
  const { v, calls } = block();
  v.fit();
  // Two providers, a row each, and the padding around them.
  assert.deepEqual(resizes(calls), [6 + 2 * ROW]);
});

test("an open provider asks for its limits as well", () => {
  const { v, calls } = block();
  v.open.add("minimax");
  v.fit();
  assert.deepEqual(resizes(calls), [6 + (ROW + LIMIT + 4) + ROW]);
});

test("the same height is not asked for again", () => {
  const { v, calls } = block();
  v.fit();
  v.fit();
  assert.deepEqual(resizes(calls), [6 + 2 * ROW]);
});

test("a block that is not in the layout asks for nothing", () => {
  const { v, calls, env } = block();
  env.layout = { id: "sidebar", size: { px: 268 }, children: [] };
  v.fit();
  assert.deepEqual(resizes(calls), []);
});

test("the rail shows a cell per provider", () => {
  const { v, calls } = block({ width: 120 });
  // The width of the sidebar is the state of the window: the block draws the
  // rail, and asks for the height of the rail.
  v.render();
  assert.deepEqual(resizes(calls), [8 + 2 * CELL]);
});

test("the width the block was given is the width of the sidebar", () => {
  const { v, calls, cx } = block({ width: 268 });
  v.measured(120, cx);
  assert.equal(v.width, 120);
  // The rail is entered when the block is drawn again.
  v.render();
  assert.deepEqual(resizes(calls), [8 + 2 * CELL]);
});

test("the zoom of the window is taken off the width", () => {
  const { v, cx, env } = block({ zoom: 2 });
  v.measured(400, cx);
  // 400 pixels of the window are 200 pixels of the layout.
  assert.equal(v.width, 200);
  assert.equal(env.zoom, 2);
});

test("the size the element reports is the width of the sidebar", () => {
  const { v, cx } = block({ width: 268 });
  const el = v.measure(fake());
  el.on_change({ width: 120 }, cx);
  assert.equal(v.width, 120);
});
