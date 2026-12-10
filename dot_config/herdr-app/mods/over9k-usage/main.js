// The Usage block of the sidebar: the plan limits of the providers this setup
// uses - MiniMax and Command Code.
//
// The presentation is Over9k's (herunan/herdr-over9k, MIT): one row per
// provider with when its fullest limit resets and how much of it is used; a
// click opens every limit as a bar; the block's height follows what is shown;
// a sidebar folded to its rail shows a cell per provider. The reading of the
// numbers is this repository's own: MiniMax's documented token plan endpoint,
// and Command Code's alpha billing routes as CodexBar reads them.
// docs/provider-contracts.md says where each of these comes from.
//
// The provider keys are read from the environment of the app, at runtime: they
// are never written in a mod, a layout or a file of this repository, and they
// never become arguments of a command.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, exec, layout, run, setShared, settings, shared, theme, window } from "herdr";
import { failure, fetchCommandCode, fetchMinimax, merge } from "./providers.js";
import { CELL, LIMIT, ROW, headline, height, left, reason, row, state } from "./display.js";

const BLOCK = "usage";

// The id of this mod. It is the id of the upstream Over9k mod, so that the
// layout of the sidebar names it the way the upstream layout does.
const MOD = "over9k-usage";

// How often the window is looked at.
const TICK_MS = 5000;

// How often the endpoint is asked.
const POLL_MS = 60000;

// How long the shell may take to give the key.
const KEY_MS = 5000;

// Is this copy the layout's (its "usage" block above the footer)? Else it is
// the mod on its own, docked at the bottom: one line across the window.
function inLayout() {
  const find = (n) => n && (n.id === BLOCK && n.content?.mod === MOD ? n : (n.children ?? []).map(find).find(Boolean));
  return Boolean(find(layout()));
}

export default class Usage extends View {
  init(_props, cx) {
    this.results = [];
    this.open = new Set(shared("usage.open") ?? []);
    this.picked = shared("usage.headline") ?? {};
    this.loading = false;
    this.error = null;
    this.askedAt = 0;
    this.width = 0;
    this.rail = this.narrow();
    this.height = 0;
    if (checking()) return;
    // One task owns the polling. It belongs to this copy of the view and ends
    // with it. It looks at the window, and asks for the numbers when the
    // window is shown and a minute has passed. The context is the task's own;
    // none is kept here.
    cx.spawn(async (cx) => {
      try {
        // The height follows the state from the start, not only after an
        // answer has come.
        this.fit();
        for (;;) {
          if (window()?.visible !== false && (!this.askedAt || Date.now() - this.askedAt >= POLL_MS)) {
            await this.load(cx);
          }
          await cx.sleep(TICK_MS);
        }
      } catch {
        // The view is closed: the task ends with it.
      }
    });
  }

  // The numbers, read again. A refresh that fails keeps the numbers that were
  // there: they are shown as stale, with the reason of the failure.
  async load(cx) {
    if (this.loading) return;
    this.loading = true;
    this.askedAt = Date.now();
    this.error = null;
    // The height follows the state, not only a good answer.
    this.fit();
    try {
      const [key, commandCodeKey] = await Promise.all([this.key("MINIMAX_API_KEY"), this.key("COMMANDCODE_API_KEY")]);
      const clock = { after: (ms, cb) => cx.timer.after(ms, () => cb()) };
      const [minimax, commandCode] = await Promise.all([
        key.reason
          ? failure("minimax", key.reason, Date.now())
          : fetchMinimax(key.value, Date.now(), clock),
        commandCodeKey.reason
          ? failure("commandcode", commandCodeKey.reason, Date.now())
          : fetchCommandCode(commandCodeKey.value, Date.now(), clock),
      ]);
      this.results = merge(this.results, [minimax, commandCode]);
    } catch (e) {
      // The numbers stay; the block says that the refresh failed.
      this.error = e?.message ?? String(e);
    } finally {
      this.loading = false;
      this.fit();
      cx.notify();
    }
  }

  // A provider key, from the environment of the app. The shell reads it there,
  // so it never becomes an argument of a command. A shell that could not run is
  // not the same as a shell that ran and found nothing.
  async key(name) {
    let r;
    try {
      r = await exec("sh", ["-c", `printf %s "$${name}"`], { timeout: KEY_MS });
    } catch {
      return { value: "", reason: "Could not read the environment" };
    }
    if (r?.code !== 0) return { value: "", reason: "Could not read the environment" };
    return { value: (r.stdout ?? "").trim(), reason: null };
  }

  // What the block shows of one provider.
  rows() {
    return this.results.map((r) => row(r));
  }

  // What the block shows besides the rows: that it is asking, why it has
  // nothing, or why the last refresh failed.
  blockState() {
    return state(this.results, { loading: this.loading, error: this.error });
  }

  color(t, used) {
    return used >= 80 ? t.ansi1 : used >= 50 ? t.ansi3 : t.ansi2;
  }

  // The block's height: every row, plus the open ones' limits, plus the note.
  fit() {
    if (!inLayout()) return;
    const h = height(this.results, this.open, this.rail, this.blockState());
    if (h !== this.height) { this.height = h; run("layout.resize", { id: BLOCK, px: h }); }
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
    setShared("usage.open", [...this.open]);
    this.fit();
    cx.notify();
  }

  // The headline of a provider is remembered, so that the row opens with the
  // same number in it. The shared state is written as a new object, so that
  // nothing else in it changes with it.
  pickHeadline(key, label, cx) {
    const picked = { ...this.picked };
    if (picked[key] === label) delete picked[key]; else picked[key] = label;
    this.picked = picked;
    setShared("usage.headline", picked);
    cx.notify();
  }

  // The sidebar folded to its rail: the block measures itself, so that the
  // state of the sidebar is the state of the window and not of the layout file.
  narrow() {
    return (this.width || this.layoutWidth()) < 160;
  }

  // The width of the sidebar as the layout file has it, before the block has
  // measured itself.
  layoutWidth() {
    const find = (n) => n && (n.id === "sidebar" ? n : (n.children ?? []).map(find).find(Boolean));
    return find(layout())?.size?.px ?? Infinity;
  }

  // The width the block has been given.
  measured(width, cx) {
    // The size of an element is in window pixels: the zoom of the window is
    // taken off, so that the width is the same as the one in the layout.
    const zoom = Number(settings()?.zoom) || 1;
    const w = Math.round(width / zoom);
    if (!w || w === this.width) return;
    this.width = w;
    // The mode follows the width that was measured: the height asked for now
    // is the height of the mode the block is in, and not of the one it was in.
    const rail = this.narrow();
    if (rail !== this.rail) this.rail = rail;
    this.fit();
    cx.notify();
  }

  // The block measures itself in both modes: the width of the sidebar is the
  // state of the window, not a number read out of the layout file. Both roots
  // measure, so that the block can leave the rail as well as enter it.
  measure(el) {
    return el.on_size_change((size, cx) => this.measured(size.width, cx));
  }

  // On its own: one line across the bottom. Each provider's name, its headline
  // limit and when it resets.
  strip(t) {
    const s = this.blockState();
    return h_flex().size_full().px(12).gap(18).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(12)
      .children(this.rows().map((r) => {
        const top = headline(r, this.picked);
        const all = r.limits.map((l) => `${l.label}: ${Math.round(l.used)}%${l.left != null ? `, resets in ${left(l.left)}` : ""}`).join("\n");
        return h_flex().id(`strip-${r.key}`).flex_none().gap(6).items_center().when(Boolean(all), (el) => el.tooltip(all))
          .child(div().text_color(t.muted).child(r.name))
          .when(Boolean(top), (el) => el.child(div().text_color(this.color(t, top.used)).child(`${Math.round(top.used)}%`))
            .when(top.left != null, (el) => el.child(div().text_size(11).text_color(t.dim).child(left(top.left)))))
          .when(r.stale && Boolean(top), (el) => el.child(this.stale(t, r)))
          .when(!top, (el) => el.child(div().text_size(11).text_color(t.dim).child(reason(r))));
      }))
      .when(!this.results.length, (el) => el.child(div().text_size(11).text_color(t.dim).child(s.message)));
  }

  // The note of a row whose numbers are out of date: how old they are, and
  // why the last refresh failed.
  stale(t, r) {
    return div().flex_none().max_w(140).truncate().text_size(10).text_color(t.dim)
      .child(r.reason ? `stale · ${r.reason}` : "stale")
      .tooltip(r.reason ? `Last refresh failed: ${r.reason}` : "These numbers are out of date");
  }

  // On the rail: a cell per provider, its name small over its headline (the
  // limit's %, in its colour, or the reason there is none). Hovering says the
  // rest; a click unfolds the sidebar with that row open.
  cells(t) {
    const s = this.blockState();
    const cells = this.rows().map((r) => {
      const top = headline(r, this.picked);
      const who = r.name;
      const what = r.limits.map((l) => `${l.label} ${Math.round(l.used)}%${l.left != null ? ` (resets in ${left(l.left)})` : ""}`).join(", ");
      const stale = r.stale ? ` (out of date: ${r.reason ?? "the last refresh failed"})` : "";
      return v_flex().id(`usage-cell-${r.key}`).h(CELL).flex_none().items_center().justify_center().rounded(8).cursor_pointer().tooltip(`${who}: ${what || reason(r)}${stale}`)
        .hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => {
          if (!r.limits.length) return;
          this.open.add(r.key);
          setShared("usage.open", [...this.open]);
          setShared("sidebar.collapsed", false);
          run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 });
          cx.notify();
        })
        .child(div().max_w_full().truncate().text_size(9.5).text_color(t.dim).child(r.name))
        .child(top ? div().text_size(11.5).text_color(this.color(t, top.used)).child(`${Math.round(top.used)}%`)
          : div().text_size(11.5).text_color(t.dim).child("–"));
    });
    if (s.message) {
      cells.push(v_flex().h(CELL).flex_none().items_center().justify_center()
        .child(div().max_w_full().truncate().text_size(9.5).text_color(t.dim).child(s.message)));
    }
    return this.measure(v_flex().id("usage-rail").w_full().pt(4).border_t(1).border_color(t.border).bg(t.chrome).children(cells));
  }

  render() {
    const t = theme();
    if (!inLayout()) return this.strip(t);
    // Folded or unfolded since the last frame: the block's height follows.
    const rail = this.narrow();
    if (rail !== this.rail) { this.rail = rail; this.fit(); }
    // A rail is a cell per provider, not a row per provider.
    if (rail) return this.cells(t);
    const dim = (s) => div().text_size(11).text_color(t.dim).child(s);
    const s = this.blockState();
    const note = s.kind === "data"
      ? (s.message ? div().w_full().h(ROW).items_center().text_size(10.5).text_color(t.dim).child(s.message) : null)
      : div().w_full().h(ROW).items_center().text_size(11).text_color(t.dim).child(s.message);
    const root = v_flex().id("usage-root").w_full().pt(3).px(10).border_t(1).border_color(t.border).bg(t.chrome).text_size(12.5)
      .children(this.rows().map((r, i) => {
        const open = this.open.has(r.key);
        const top = headline(r, this.picked);
        return v_flex().w_full()
          .when(i > 0, (el) => el.border_t(1).border_color(t.border))
          .child(h_flex().id(`usage-${r.key}`).h(ROW).px(4).gap(6).items_center().rounded(8)
            .when(r.limits.length > 0, (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.toggle(r.key, cx)))
            // Name shrinks too (the name is cut) once the reset time is gone,
            // so the right side never moves.
            .child(h_flex().min_w(0).flex_shrink(1).gap(6).items_center().overflow_hidden()
              .child(div().min_w(0).truncate().text_color(t.muted).child(r.name)))
            // The reset time gives way first when the sidebar is narrow (cut, then
            // gone); the %, the reason and the arrow stay put.
            .child(h_flex().flex_1().min_w(0).justify_end().overflow_hidden()
              .when(Boolean(top) && !open && top.left != null, (el) => el.child(h_flex().id(`reset-${r.key}`).min_w(0).gap(3).items_center().tooltip(`Resets in ${left(top.left)}`)
                .child(dim(left(top.left)).min_w(0).truncate()))))
            .when(Boolean(top) && !open, (el) => el
              .child(div().w(32).flex_none().flex().justify_end().text_color(this.color(t, top.used)).child(`${Math.round(top.used)}%`)))
            .when(r.stale && Boolean(top), (el) => el.child(this.stale(t, r)))
            .when(!top, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(reason(r))))
            .when(r.limits.length > 0, (el) => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().flex_shrink_0()).text_color(t.dim)))
          .when(open && r.limits.length > 0, (el) => el.child(v_flex().px(4).pb(4).children([...r.limits].sort((a, b) => (b.label === this.picked[r.key]) - (a.label === this.picked[r.key])).map((l) =>
            h_flex().id(`limit-${r.key}-${l.label}`).h(LIMIT).items_center().gap(7).text_size(11.5).rounded(4).cursor_pointer()
              .hover((x) => x.bg(t.hover))
              .on_click((_e, cx) => this.pickHeadline(r.key, l.label, cx))
              .tooltip(l.label === this.picked[r.key] ? "Unpin as headline number" : "Pin as headline number")
              .child(div().w(82).flex_none().truncate().text_color(l.label === this.picked[r.key] ? t.accent : t.muted).child(l.label))
              .child(div().flex_1().h(3).rounded(2).bg(t.raised)
                .child(div().h(3).rounded(2).bg(this.color(t, l.used)).w(`${Math.max(l.used > 0 ? 3 : 0, l.used)}%`)))
              .child(div().w(30).flex_none().flex().justify_end().text_color(this.color(t, l.used)).child(`${Math.round(l.used)}%`))
              .child(div().w(44).flex_none().flex().justify_end().text_size(10.5).text_color(t.dim).child(l.left != null ? left(l.left) : ""))))));
      }))
      .when(Boolean(note), (el) => el.child(note));
    return this.measure(root);
  }
}
