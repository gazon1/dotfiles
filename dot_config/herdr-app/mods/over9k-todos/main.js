// The Over9k To-do panel: project tabs, due dates, a completed section and a
// Markdown list per repository. The panel and the local todo.mjs CLI use one
// store (store.mjs), so every mutation is locked and atomically replaced.
// Repository identity is the canonical Git common directory: worktrees share a
// list, while two repositories with the same name get different files. The
// panel reads and mutates only through todo.mjs; it never edits project files.
// Log, Sync, setup hints and provider hooks are deliberately absent.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { runningIn, agentName, taskPrompt, shellQuote } from "./agent-target.js";
import { theme, appHome, watchFolder, knownAgents, run, notify, hc, agents, spaces, focused, shared, panes, checking, exec, home } from "herdr";

const multi = (e) => Boolean(e?.modifiers && (e.modifiers.shift || e.modifiers.platform || e.modifiers.control));
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// over9k's project colours (MARK, hue): the same project, the same colour.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
function hue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)) >>> 0;
  const keys = Object.keys(MARK);
  return MARK[keys[h % keys.length]];
}

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// The computer's date and time preferences: day/month/year order and
// separator (its locale's d_fmt), 12- or 24-hour clock (GNOME's clock-format,
// macOS's 12/24-hour switch, else the locale's t_fmt). Read once at start
// (loadFormat); until then, and when nothing answers, 24-hour day/month/year.
const FORMAT_SH = `if [ "$(uname)" = Darwin ]; then
  loc=$(defaults read -g AppleLocale 2>/dev/null); loc=\${loc%%@*}
  LC_ALL="\${loc:-en_US}.UTF-8" locale -k d_fmt t_fmt 2>/dev/null
  [ "$(defaults read -g AppleICUForce24HourTime 2>/dev/null)" = 1 ] && echo 'clock="24h"'
  [ "$(defaults read -g AppleICUForce12HourTime 2>/dev/null)" = 1 ] && echo 'clock="12h"'
else
  locale -k d_fmt t_fmt 2>/dev/null
  c=$(gsettings get org.gnome.desktop.interface clock-format 2>/dev/null | tr -d "'")
  [ -n "$c" ] && echo "clock=\\"$c\\""
fi; true`;
let FMT = { order: ["d", "m", "y"], sep: "/", h12: false };
async function loadFormat() {
  const r = await exec("sh", ["-c", FORMAT_SH]).catch(() => null);
  const kv = Object.fromEntries([...(r?.stdout ?? "").matchAll(/^(\w+)="(.*)"$/gm)].map((m) => [m[1], m[2]]));
  const d = (kv.d_fmt ?? "").replace(/%D/g, "%m/%d/%y").replace(/%F/g, "%Y-%m-%d");
  const at = { d: d.search(/%[de]/), m: d.search(/%m/), y: d.search(/%[yY]/) };
  if (at.d >= 0 && at.m >= 0 && at.y >= 0) FMT.order = Object.keys(at).sort((a, b) => at[a] - at[b]);
  FMT.sep = /%[a-zA-Z]([^%\s])/.exec(d)?.[1] ?? FMT.sep;
  FMT.h12 = kv.clock ? kv.clock === "12h" : /%[Ilpr]/.test(kv.t_fmt ?? "");
}
// A date as the computer writes it: "4/11" (no year) or "04/11/2026" (`full`).
function fmtDate(d, full = false) {
  const part = { d: full ? pad(d.getDate()) : String(d.getDate()), m: full ? pad(d.getMonth() + 1) : String(d.getMonth() + 1), y: String(d.getFullYear()) };
  return FMT.order.filter((k) => full || k !== "y").map((k) => part[k]).join(FMT.sep);
}
// "HH:MM" as the computer's clock shows it: "15:30", or "3:30pm".
function fmtTime(hm) {
  if (!FMT.h12 || !hm) return hm;
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${pad(m)}` : ""}${h < 12 ? "am" : "pm"}`;
}
// A typed day and month ("4/11", "4.11", "4-11", "4/11/2027") in the computer's
// order: [month, day, year or undefined].
function readDayMonth(word) {
  const m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(word);
  if (!m) return null;
  const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : undefined;
  const order = FMT.order.filter((k) => k !== "y");
  return order[0] === "d" ? [+m[2], +m[1], y] : [+m[1], +m[2], y];
}

// Ways to say when, after "@" (one word; a time may follow a day word):
//   today, tonight (20:00), tomorrow / tmr / tmrw
//   mon … sun (the coming one), nextfri (next week's), weekend (Saturday),
//   eow / "end of week" (Friday), "next week" (Monday), eom / "end of month",
//   "next month" (the 1st); "in 2 hours", "in a day", "this fri" (as below, spaced)
//   morning 9:00, noon 12:00, afternoon 14:00, evening 18:00, eod 17:00
//     (today, or tomorrow once that time has passed)
//   in30m, in2h, in3d, in2w, in1mo (from now)
//   4/11, 4/11/2027 (day and month in the computer's order), 2026-11-04, 12nov, nov12
//   14:30, 9am, 9:30pm (today, or tomorrow once passed)
// e.g. "@fri 9am", "@nextweek morning", "@12nov 15:00".
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PARTS = { morning: "09:00", noon: "12:00", midday: "12:00", afternoon: "14:00", evening: "18:00", tonight: "20:00", eod: "17:00", midnight: "00:00" };
// A time: "14:30", "9am", "9:30pm", "3p", "3.30pm", "9 a.m.", "15h", "15h30",
// "1530", "5 o'clock", "15" (13–23 can only be an hour), or a part of the day.
// `loose`: any bare hour counts (it follows a day or "at"): 1–7 read as the
// afternoon ("fri 3" → 15:00), and every hour before noon does after an
// evening word (`pm`: "tonight 9" → 21:00).
function readTime(s, loose = false, pm = false) {
  let w = (s ?? "").toLowerCase().replace(/\s+/g, "").replace(/([ap])\.m\.?$/, "$1m");
  if (PARTS[w]) return PARTS[w];
  const oclock = /o'?clock$/.test(w);
  w = w.replace(/o'?clock$/, "");
  const m = /^(\d{1,2})(?:[:.](\d{2})|h(\d{2})?|(\d{2}))?([ap]m?)?$/.exec(w);
  if (!m) return null;
  let h = +m[1]; const min = +(m[2] ?? m[3] ?? m[4] ?? 0);
  const bare = !m[2] && !m[4] && !w.includes("h") && !m[5];
  if (bare && !oclock && !loose && !(h >= 13 && h <= 23)) return null;
  if (m[5]) { if (h > 12 || h === 0) return null; if (h === 12) h = 0; if (m[5][0] === "p") h += 12; }
  else if (bare && h >= 1 && h < 12 && (pm || h <= 7)) h += 12;
  return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
}
const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const plusDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayOf = (s) => DAYS.findIndex((x) => s.startsWith(x));
const monthOf = (s) => (s.length >= 3 ? MONTHS.findIndex((x) => s.startsWith(x)) : -1);
// A date this year, or next year's once it has passed.
function ahead(mo, da, today) {
  const d = new Date(today.getFullYear(), mo, da);
  if (d.getMonth() !== mo) return null;
  if (d < today) d.setFullYear(d.getFullYear() + 1);
  return d;
}
// One "@" word as { d: the day, at: "HH:MM" or null }, or null when it isn't one.
function readWhen(word, now = new Date()) {
  const w = word.toLowerCase(), today = startOf(now), dow = today.getDay();
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let m;
  if (w === "today") return { d: today, at: null };
  if (w === "tonight") return { d: today, at: PARTS.tonight };
  if (["tomorrow", "tmr", "tmrw", "tom"].includes(w)) return { d: plusDays(today, 1), at: null };
  if (PARTS[w]) return { d: PARTS[w] <= hm ? plusDays(today, 1) : today, at: PARTS[w] };
  if (w === "weekend") return { d: plusDays(today, dow === 0 ? 0 : 6 - dow), at: null };
  if (w === "eow") return { d: plusDays(today, (5 - dow + 7) % 7), at: null };
  if (w === "nextweek") return { d: plusDays(today, (1 - dow + 7) % 7 || 7), at: null };
  if (w === "eom") return { d: new Date(today.getFullYear(), today.getMonth() + 1, 0), at: null };
  if (w === "nextmonth") return { d: new Date(today.getFullYear(), today.getMonth() + 1, 1), at: null };
  if ((m = /^next([a-z]{3,})$/.exec(w)) && dayOf(m[1]) >= 0) {
    const monday = plusDays(today, (1 - dow + 7) % 7 || 7);
    return { d: plusDays(monday, (dayOf(m[1]) + 6) % 7), at: null };
  }
  if (/^[a-z]{3,}$/.test(w) && dayOf(w) >= 0) return { d: plusDays(today, (dayOf(w) - dow + 7) % 7 || 7), at: null };
  if ((m = /^in(\d+)(m|min|mins|h|hr|hrs|d|w|wk|mo)$/.exec(w))) {
    const n = +m[1], u = m[2];
    if (/^(m|min|mins|h|hr|hrs)$/.test(u)) {
      const t = new Date(now.getTime() + n * (u.startsWith("h") ? 3600000 : 60000));
      return { d: startOf(t), at: `${pad(t.getHours())}:${pad(t.getMinutes())}` };
    }
    if (u === "mo") { const d = new Date(today); d.setMonth(d.getMonth() + n); return { d, at: null }; }
    return { d: plusDays(today, n * (u === "d" ? 1 : 7)), at: null };
  }
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(w))) return { d: new Date(+m[1], +m[2] - 1, +m[3]), at: null };
  const dm = readDayMonth(w);
  if (dm) { const [mo, da, y] = dm; const d = y ? new Date(y, mo - 1, da) : ahead(mo - 1, da, today); return d ? { d, at: null } : null; }
  if ((m = /^(\d{1,2})([a-z]{3,})$/.exec(w) ?? /^([a-z]{3,})(\d{1,2})$/.exec(w))) {
    const [da, mon] = /^\d/.test(m[1]) ? [+m[1], m[2]] : [+m[2], m[1]];
    const d = monthOf(mon) >= 0 ? ahead(monthOf(mon), da, today) : null;
    return d ? { d, at: null } : null;
  }
  const at = readTime(w);
  if (at) return { d: at <= hm ? plusDays(today, 1) : today, at };
  return null;
}
// A phrase as the one word readWhen knows: "next week" → nextweek, "in 2 hours"
// → in2h, "in a day" → in1d, "end of week" → eow, "this fri" → fri, "12 nov" → 12nov.
function normWhen(s) {
  const w = s.toLowerCase().replace(/\s+/g, "");
  const m = /^in(\d+|an?|one)(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mo)$/.exec(w);
  if (m) {
    const u = m[2].startsWith("mo") ? "mo" : m[2] === "m" || m[2].startsWith("mi") ? "m" : m[2][0];
    return `in${/^\d+$/.test(m[1]) ? m[1] : "1"}${u}`;
  }
  return { endofweek: "eow", endofmonth: "eom", endofday: "eod", thisweekend: "weekend", thisweek: "eow", thismonth: "eom" }[w] ?? w.replace(/^this(?=[a-z]{3,}$)/, "");
}
// "@tomorrow 15:00", "@fri 9am", "@next week morning", "@in 2 hours" in what's
// typed: the due ("YYYY-MM-DD" or "YYYY-MM-DD HH:MM") and the text without it.
// The longest run of up to four words after "@" that reads as a when wins, then
// a time may follow ("at" before it is fine).
function takeDue(text) {
  const head = /(?:^|\s)@(?=\S)/.exec(text);
  if (!head) return { text, due: null };
  const from = head.index + head[0].length;
  const words = [...text.slice(from).matchAll(/\S+/g)].slice(0, 9).map((x) => ({ w: x[0], end: from + x.index + x[0].length }));
  const lw = (i) => words[i]?.w.toLowerCase() ?? "";
  // A time from word i ("at" before it, a spaced "pm" after it): [time, its last word] or null.
  const timeAt = (i, loose = false, pm = false) => {
    if (lw(i) === "at") { i++; loose = true; }
    if (/^[ap]\.?m\.?$/.test(lw(i + 1))) { const t = readTime(`${lw(i)}${lw(i + 1)}`); if (t) return [t, i + 1]; }
    const t = readTime(lw(i), loose, pm);
    return t ? [t, i] : null;
  };
  // A day from word i (up to four words, "on" before it): [when, its last word] or null.
  const dayAt = (i) => {
    if (lw(i) === "on") i++;
    for (let k = Math.min(4, words.length - i); k >= 1; k--) {
      const when = readWhen(normWhen(words.slice(i, i + k).map((x) => x.w).join(" ")));
      if (when) return [when, i + k - 1];
    }
    return null;
  };
  let when, end;
  const t0 = lw(0) === "tonight" ? null : timeAt(0);
  if (t0) {
    // A time first: a day may follow ("3pm tomorrow"), else today or tomorrow.
    const d = dayAt(t0[1] + 1);
    if (d && !d[0].at) [when, end] = [{ d: d[0].d, at: t0[0] }, d[1]];
    else [when, end] = [readWhen(t0[0]), t0[1]];
  } else {
    const d = dayAt(0);
    if (!d) return { text, due: null };
    [when, end] = [{ ...d[0] }, d[1]];
    const t = timeAt(end + 1, true, (when.at ?? "") >= "12:00");
    if (t) [when.at, end] = [t[0], t[1]];
  }
  const rest = (text.slice(0, head.index) + " " + text.slice(words[end].end)).replace(/\s+/g, " ").trim();
  return { text: rest, due: when.at ? `${dayKey(when.d)} ${when.at}` : dayKey(when.d) };
}
// The phrases offered while typing after "@" (each also works as typed).
const PHRASES = ["today", "tonight", "tomorrow", "morning", "noon", "afternoon", "evening", "end of day", "this weekend", "end of week", "next week",
  "next mon", "next tue", "next wed", "next thu", "next fri", "next sat", "next sun", "end of month", "next month",
  "in 30 minutes", "in 1 hour", "in 2 hours", "in 3 hours", "in 1 day", "in 2 days", "in 3 days", "in 1 week", "in 2 weeks", "in 1 month"];

// A due as words: "today 15:00", "tomorrow", "fri 9:00", "4/11" (in the computer's formats).
function dueWords(due) {
  const [day, at] = due.split(" ");
  const d = new Date(`${day}T00:00:00`), now = new Date();
  const diff = Math.round((d - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const words = diff === 0 ? "today" : diff === 1 ? "tomorrow" : diff === -1 ? "yesterday" : diff > 1 && diff < 7 ? DAYS[d.getDay()] : fmtDate(d);
  return at ? `${words} ${fmtTime(at)}` : words;
}
// When it was ticked: "15:30" (today), "yesterday 9:00", "mon 9:00", "28/10".
function doneWords(on) {
  const [day, at] = on.split(" ");
  const d = new Date(`${day}T00:00:00`), now = new Date();
  const diff = Math.round((d - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  // Today: just the time.
  if (diff === 0) return at ? fmtTime(at) : "today";
  const words = diff === -1 ? "yesterday" : diff < 0 && diff > -7 ? DAYS[d.getDay()] : fmtDate(d);
  return at ? `${words} ${fmtTime(at)}` : words;
}
const overdue = (due) => (due.includes(" ") ? new Date(due.replace(" ", "T")) : new Date(`${due}T23:59:59`)) < new Date();

// What to offer for the word being typed (the last one): "#…" projects,
// "@…" days, dates and times, and a time after "@<day> ". Each: what goes in
// (replacing that word), a label and a hint.
const TIMES = () => { const out = []; for (let h = 7; h <= 22; h++) for (const m of [0, 30]) out.push(FMT.h12 ? fmtTime(`${pad(h)}:${pad(m)}`) : `${h}:${pad(m)}`); return out; };
function suggest(value, projects) {
  const last = /(\S*)$/.exec(value)[1];
  const lower = last.toLowerCase();
  const now = new Date();
  const dayHint = (d) => `${DAYS[d.getDay()][0].toUpperCase()}${DAYS[d.getDay()].slice(1)} ${fmtDate(d)}`;
  const timeList = (want) => {
    const ampm = /^(\d{1,2})(a|p)/i.exec(want);
    if (ampm) return [`${ampm[1]}${ampm[2].toLowerCase()}m`, `${ampm[1]}:30${ampm[2].toLowerCase()}m`];
    return TIMES().filter((x) => !want || x.startsWith(want) || pad(+x.split(":")[0]) === want.padStart(2, "0").slice(0, 2) && x.startsWith(String(+want)));
  };
  if (lower.startsWith("#")) {
    const want = lower.slice(1);
    return projects.filter((p) => !want || p.key.toLowerCase().startsWith(want) || p.name.toLowerCase().startsWith(want)).slice(0, 7)
      .map((p) => ({ insert: `#${p.key}`, label: p.name, hint: p.key !== p.name ? p.key : "", color: p.color }));
  }
  // When a word lands, as its hint: "today 9:00", "Fri 7/11 9:00".
  const hintOf = (word) => {
    const r = readWhen(word, now);
    if (!r) return null;
    const diff = Math.round((r.d - startOf(now)) / 86400000);
    return `${diff === 0 ? "today" : diff === 1 ? "tomorrow" : dayHint(r.d)}${r.at ? ` ${fmtTime(r.at)}` : ""}`;
  };
  // Further words of an "@" phrase: "@next w" → week, "@in 2 h" → hours.
  const ph = /(?:^|\s)@([a-z]+(?:\s+[a-z0-9]*){1,3})$/i.exec(value);
  if (ph && !lower.startsWith("@")) {
    const typed = ph[1].toLowerCase().replace(/\s+/g, " "), n = /^in (\d+) ?[a-z]*$/.exec(typed)?.[1];
    const list = n ? ["minutes", "hours", "days", "weeks", "months"].map((u) => `in ${n} ${+n === 1 ? u.slice(0, -1) : u}`) : PHRASES;
    const got = list.filter((p) => p.startsWith(typed) && p !== typed).map((p) => ({ p, hint: hintOf(normWhen(p)) })).filter((x) => x.hint).slice(0, 7)
      .map(({ p, hint }) => ({ insert: p.slice(typed.length - last.length), label: p, hint }));
    if (got.length) return got;
  }
  if (lower.startsWith("@")) {
    const want = lower.slice(1), out = [];
    const offer = (words) => words.filter((w) => w.startsWith(want)).map((w) => ({ w, hint: hintOf(w) })).filter((x) => x.hint).slice(0, 7)
      .map(({ w, hint }) => ({ insert: `@${w}`, label: w, hint }));
    if (/^\d/.test(want)) {
      // A date (4/11, 4/11/2027) or a time (14:30, 9am) or a day and month (12nov).
      if (/[/.-]/.test(want) && !/^\d{1,2}:/.test(want)) {
        for (let k = 0; k < 400 && out.length < 7; k++) { const d = plusDays(now, k); const md = fmtDate(d); if (md.startsWith(want.replace(/[/.-]/g, FMT.sep)) && !out.some((x) => x.label === md)) out.push({ insert: `@${md}`, label: md, hint: dayHint(d) }); }
        return out;
      }
      const dm = /^(\d{1,2})([a-z]*)$/.exec(want);
      if (dm && dm[2]) return offer(MONTHS.map((x) => `${dm[1]}${x}`));
      const mins = (x) => { const t = readTime(x); return t ? +t.slice(0, 2) * 60 + +t.slice(3) : 0; };
      const nowMin = now.getHours() * 60 + now.getMinutes();
      return timeList(want).slice(0, 7).map((x) => ({ insert: `@${x}`, label: x, hint: mins(x) <= nowMin ? "tomorrow" : "today" }));
    }
    // "in…": from now.
    if (/^in\d*[a-z]*$/.test(want) && want.startsWith("i")) {
      const n = /^in(\d+)/.exec(want)?.[1];
      if (!n) return PHRASES.filter((p) => p.startsWith("in ")).map((p) => ({ p, hint: hintOf(normWhen(p)) })).slice(0, 7).map(({ p, hint }) => ({ insert: `@${p}`, label: p, hint }));
      return offer(["m", "h", "d", "w", "mo"].map((u) => `in${n}${u}`));
    }
    // A month and day: "nov", "nov1…".
    const md = /^([a-z]{3,})(\d{0,2})$/.exec(want);
    if (md && monthOf(md[1]) >= 0 && !(dayOf(md[1]) >= 0) && (md[2] || md[1].length >= 3)) {
      const mon = MONTHS[monthOf(md[1])], days = [];
      for (let k = 1; k <= 31; k++) if (String(k).startsWith(md[2])) days.push(`${mon}${k}`);
      const got = offer(days.filter((x) => x.startsWith(want) || md[2] === ""));
      if (got.length) return got;
    }
    const coming = []; for (let k = 2; k < 8; k++) coming.push(DAYS[plusDays(now, k).getDay()]);
    const list = [...PHRASES.slice(0, 3), ...coming, ...PHRASES.slice(3)];
    return list.filter((w) => w.startsWith(want)).map((w) => ({ w, hint: hintOf(normWhen(w)) })).filter((x) => x.hint).slice(0, 7)
      .map(({ w, hint }) => ({ insert: `@${w}`, label: w, hint }));
  }
  // A time after a day: "@fri 9…".
  if (/(?:^|\s)@\S+\s+\S*$/.test(value) && /^\d/.test(lower) && !/(?:^|\s)@\d/.test(value.slice(0, value.length - last.length).trim().split(/\s+/).slice(-1)[0] ?? "")) {
    return timeList(lower).slice(0, 7).map((x) => ({ insert: x, label: x, hint: "" }));
  }
  return [];
}

export default class Todos extends View {
  init(_props, cx) {
    this.lists = {}; // canonical identity -> { identity, slug, items, rawHash, folder? }
    this.here = null;
    this.hereFolder = null;
    this.hereFrom = null;
    this.hereError = null;
    this.error = null;
    this.malformed = [];
    this.dataDir = null;
    this.cli = `${appHome().replace(/\\/g, "/")}/mods/over9k-todos/todo.mjs`;
    this.cliOk = false;
    this.refreshing = null;
    try { this.mode = localStorage.getItem("todos.mode") === "all" ? "all" : "here"; } catch { this.mode = "here"; }
    this.filter = null;
    this.editing = null; // { identity, i, text }
    this.hover = null;
    this.input = InputState.new({ placeholder: "Add a to-do (#project @when)" });
    this.typed = "";
    this.sugAt = 0;
    this.sugOff = null; // the text Esc hid suggestions for
    this.input.on("change", (_e, cx) => { this.typed = this.input.value(); this.sugAt = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => { if (this.sugs?.length) this.accept(cx); else this.add(this.input.value(), cx); });
    this.editInput = InputState.new({});
    this.editInput.on("submit", (_e, cx) => this.saveEdit(cx));
    this.editInput.on("blur", (_e, cx) => this.saveEdit(cx));
    this.startFor = null;
    this.agentChoices = [];
    this.sel = new Map();
    this.anchor = null;
    if (checking()) return;

    cx.spawn(async (cx) => {
      await loadFormat();
      const version = await exec(this.cli, ["--version"], { timeout: 5000 }).catch(() => null);
      this.cliOk = version?.code === 0;
      if (!this.cliOk) this.error = `The local task command is unavailable: ${this.cli}`;
      this.findHere(cx);
      await this.refresh(cx);
      for (;;) {
        if (this.dataDir) await watchFolder(this.dataDir).catch(() => cx.sleep(3000));
        else await cx.sleep(3000);
        await this.refresh(cx);
      }
    });
    cx.timer.every(1000, (cx) => this.findHere(cx));
    cx.timer.every(15000, (cx) => cx.spawn(async (cx) => this.refresh(cx)));
    cx.spawn(async (cx) => {
      this.agentChoices = (await knownAgents().catch(() => [])).filter((agent) => agent.installed);
      cx.notify();
    });
  }

  // The local panel owns no global state. A remote space is named as unsupported
  // rather than reading a host path that the remote agent cannot reach.
  async refresh(cx) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      if (!this.cliOk) return;
      const all = await exec(this.cli, ["list", "--json", "--all"], { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error) }));
      let parsed = null;
      try { parsed = all.code === 0 ? JSON.parse(all.stdout) : null; } catch {}
      if (!parsed) {
        this.error = (all.stderr || "Could not read the To-do store.").trim();
        return;
      }
      this.error = null;
      this.dataDir = parsed.dataDir;
      this.malformed = parsed.malformed ?? [];
      const lists = Object.fromEntries(parsed.projects.map((entry) => [entry.identity, entry]));
      this.here = null;
      if (this.hereFolder) this.hereError = null;
      if (this.hereFolder) {
        const current = await exec(this.cli, ["list", "--json", "--project", this.hereFolder], { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error) }));
        try {
          if (current.code === 0) {
            this.here = { ...JSON.parse(current.stdout), folder: this.hereFolder };
            lists[this.here.identity] = this.here;
          } else this.hereError = (current.stderr || "Could not read this project's list.").trim();
        } catch { this.hereError = "Could not read this project's list."; }
      }
      this.lists = lists;
    })();
    try { await this.refreshing; } finally { this.refreshing = null; }
    cx.notify();
  }

  findHere(cx) {
    const f = focused(), s = spaces().find((x) => x.active);
    if (f?.agent || (f?.terminal && agents().some((a) => a.address === f.terminal))) this.lastAgent = f.agent ?? f.terminal;
    if (s?.machine) {
      const key = `remote:${s.machine}`;
      if (key === this.hereFrom) return;
      this.hereFrom = key;
      this.hereFolder = null;
      this.here = null;
      this.hereError = "To-do is local-only: this space is on another machine, where the installed CLI is not available.";
      return cx.notify();
    }
    const from = (f?.cwd || s?.folder || home()).replace(/\/+$/, "");
    const atHome = from === home().replace(/\/+$/, "");
    if (from === this.hereFrom) return;
    this.hereFrom = from;
    this.hereFolder = atHome ? null : from;
    this.here = null;
    this.hereError = atHome ? "Open a project folder to see its list." : null;
    cx.spawn(async (cx) => this.refresh(cx));
  }

  name(folder) {
    if (folder === home()) return "~";
    return (shared("projects.names") ?? {})[folder] || folder.split("/").pop();
  }
  listName(list) {
    return list?.folder ? this.name(list.folder) : list?.slug || "project";
  }
  color(list, t) {
    return list?.folder === home() ? t.muted : hue(this.listName(list));
  }

  projectMatches(tag) {
    const want = tag.toLowerCase();
    const known = [...new Set([...Object.values(this.lists).map((list) => list.folder), ...spaces().filter((space) => !space.machine).map((space) => (space.folder ?? "").replace(/\/+$/, "")),
      ...Object.keys(shared("projects.names") ?? {}), ...(shared("projects.pinned") ?? []), ...(shared("projects.auto") ?? [])].filter((folder) => folder && folder !== home()))];
    const names = (folder) => [this.name(folder), folder.split("/").pop()].map((name) => name.toLowerCase());
    const exact = known.filter((folder) => names(folder).includes(want));
    if (exact.length) return exact;
    return known.filter((folder) => names(folder).some((name) => name.startsWith(want)));
  }

  // "#name" only resolves when one project matches. Two repositories with the
  // same human-readable name are reported as ambiguous, never guessed.
  projectFor(tag) {
    const matches = this.projectMatches(tag);
    return matches.length === 1 ? matches[0] : null;
  }

  itemKey(identity, index) {
    return JSON.stringify([identity, index]);
  }

  // All, or only the project you're in (kept for next time); picks are dropped.
  setMode(mode) {
    this.mode = mode;
    try { localStorage.setItem("todos.mode", mode); } catch {}
    this.unpick();
  }

  // One CLI invocation, one lock, one atomic replacement. The expected hash
  // keeps a click from acting on a list that changed since it was drawn.
  async mutate(command, args, target, cx, extra = []) {
    if (!this.cliOk) {
      notify({ title: "To-do was not changed", body: this.error || "The local task command is unavailable.", level: "warning" });
      return null;
    }
    const argv = [command, "--json"];
    if (target.identity) argv.push("--identity", target.identity);
    else if (target.folder) argv.push("--project", target.folder);
    else return null;
    if (target.rawHash !== undefined) argv.push("--expect", target.rawHash ?? "missing");
    argv.push(...extra, "--", ...args.map(String));
    const result = await exec(this.cli, argv, { timeout: 10000 }).catch((error) => ({ code: 1, stderr: String(error?.message ?? error), stdout: "" }));
    if (result.code !== 0) {
      notify({ title: "To-do was not changed", body: (result.stderr || result.stdout || "The task command failed.").trim(), level: "warning" });
      return null;
    }
    try { return JSON.parse(result.stdout); } catch { return null; }
  }

  // What an agent is told for to-do `x` (or several). The exact command is
  // included only after the installed CLI answered its version check.
  taskFor(x) {
    const xs = [x].flat();
    const command = this.cliOk && this.hereFolder
      ? (item) => `${shellQuote(this.cli)} done --project ${shellQuote(this.hereFolder)} -- ${shellQuote(item.text)}`
      : null;
    return taskPrompt(xs, command);
  }

  // The picked to-dos as they are now (by their text: an agent may have moved them).
  picked() {
    return [...this.sel].map(([key, text]) => {
      try {
        const [identity, i] = JSON.parse(key), list = this.lists[identity], item = list?.items[i];
        return item && item.text === text ? { ...item, identity, i, folder: list.folder ?? null, key } : null;
      } catch { return null; }
    }).filter(Boolean);
  }

  // Shift+click picks every to-do from the last picked one to this one (as
  // shown); Cmd/Meta or Ctrl+click adds or drops one.
  pick(x, e, cx) {
    const key = x.key, order = this.visible ?? [];
    const from = order.findIndex((y) => y.key === this.anchor), to = order.findIndex((y) => y.key === key);
    if (e?.modifiers?.shift && from >= 0 && to >= 0) {
      if (!(e.modifiers.platform || e.modifiers.control)) this.sel.clear();
      order.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((y) => this.sel.set(y.key, y.text));
    } else {
      this.sel.has(key) ? this.sel.delete(key) : this.sel.set(key, x.text);
      this.anchor = key;
    }
    if (!this.sel.size && this.startFor === "sel") this.startFor = null;
    cx.notify();
  }
  unpick() { this.sel.clear(); this.anchor = null; if (this.startFor === "sel") this.startFor = null; }

  // Ticks the picked ones (or unticks them, when they're all ticked already).
  tickPicked(cx) {
    const xs = this.picked(), on = xs.some((x) => !x.done);
    cx.spawn(async (cx) => {
      for (const identity of new Set(xs.map((x) => x.identity))) {
        const target = this.lists[identity];
        if (!target) continue;
        let expected = target.rawHash;
        for (const x of xs.filter((item) => item.identity === identity && item.done !== on).sort((a, b) => a.i - b.i)) {
          const result = await this.mutate(on ? "done" : "undo", [x.i + 1], { identity, rawHash: expected }, cx);
          if (!result) break;
          expected = result.rawHash;
        }
      }
      this.unpick();
      await this.refresh(cx);
    });
  }

  deletePicked(cx) {
    const xs = this.picked();
    cx.spawn(async (cx) => {
      for (const identity of new Set(xs.map((x) => x.identity))) {
        let expected = this.lists[identity]?.rawHash;
        for (const x of xs.filter((item) => item.identity === identity).sort((a, b) => b.i - a.i)) {
          const result = await this.mutate("rm", [x.i + 1], { identity, rawHash: expected }, cx);
          if (!result) break;
          expected = result.rawHash;
        }
      }
      this.unpick();
      await this.refresh(cx);
    });
  }

  async toggle(x, cx) {
    const result = await this.mutate(x.done ? "undo" : "done", [x.i + 1], this.lists[x.identity], cx);
    if (result) await this.refresh(cx);
  }

  async removeOne(x, cx) {
    const result = await this.mutate("rm", [x.i + 1], this.lists[x.identity], cx);
    if (result) await this.refresh(cx);
  }

  async clearDone(xs, cx) {
    for (const identity of new Set(xs.map((x) => x.identity))) {
      const target = this.lists[identity];
      if (target) await this.mutate("clear", [], target, cx);
    }
    await this.refresh(cx);
  }

  // Local agents only. The user picks the exact running conversation, or one
  // installed program for a new one; there is no provider-specific default.
  running() {
    return runningIn(agents(), panes(), this.hereFolder).sort((a, b) => (b.address === this.lastAgent) - (a.address === this.lastAgent));
  }

  sendTo(a, x) {
    this.startFor = null;
    const xs = [x].flat();
    hc(["send", a.address, this.taskFor(xs)]).catch(() => null);
    run("pane.focus", { terminal: a.address });
    notify({ title: `Sent to ${agentName(a)}`, body: `${xs.map((y) => y.text).join("\n")}\n\nThe item stays open until the task command marks it done.`, level: "info" });
  }

  startAgent(a, x) {
    this.startFor = null;
    const xs = [x].flat(), folder = this.hereFolder, task = this.taskFor(xs);
    if (!folder || !a?.run) return;
    const first = xs.length > 1 ? `${xs.length} to-dos` : xs[0].text;
    const name = first.length > 28 ? `${first.slice(0, 27)}\u2026` : first;
    run("space.new", { name: this.name(folder), folder, tab: name, argv: a.run, task, machine: "" });
    notify({ title: `Started ${a.name}`, body: `${xs.map((y) => y.text).join("\n")}\n\nThe item stays open until the task command marks it done.`, level: "info" });
  }

  // Projects to offer after "#": ones with to-dos, open spaces, listed projects.
  projectChoices(t) {
    const folders = [...new Set([...Object.values(this.lists).map((list) => list.folder), ...spaces().filter((space) => !space.machine).map((space) => (space.folder ?? "").replace(/\/+$/, "")),
      ...(shared("projects.pinned") ?? []), ...(shared("projects.auto") ?? [])].filter((folder) => folder && folder !== home()))];
    const hereFirst = (folder) => (folder === this.hereFolder ? 0 : 1);
    return folders.sort((a, b) => hereFirst(a) - hereFirst(b) || this.name(a).localeCompare(this.name(b)))
      .map((folder) => ({ key: folder.split("/").pop(), name: this.name(folder), color: this.color({ folder }, t) }));
  }

  accept(cx) {
    const s = this.sugs?.[this.sugAt];
    if (!s) return;
    const value = this.input.value().replace(/\S*$/, "") + s.insert + " ";
    this.input.set_value(value);
    this.input.set_selected_range?.({ start: value.length, end: value.length });
    this.typed = value;
    this.sugAt = 0;
    cx.notify();
  }

  add(typed, cx) {
    let text = typed.trim();
    if (!text) return;
    let folder = this.hereFolder;
    const tag = /(?:^|\s)#([\w.-]+)/.exec(text);
    if (tag) {
      folder = this.projectFor(tag[1]);
      if (!folder) {
        notify({ title: "Project is not unique", body: `No single project matches #${tag[1]}.`, level: "warning" });
        return;
      }
      text = (text.slice(0, tag.index) + text.slice(tag.index + tag[0].length)).replace(/\s+/g, " ").trim();
    }
    if (!folder) {
      notify({ title: "No project", body: "Open a project folder or use #project.", level: "warning" });
      return;
    }
    const { text: rest, due } = takeDue(text);
    if (!rest) return;
    const list = Object.values(this.lists).find((entry) => entry.folder === folder);
    this.input.set_value("");
    this.typed = "";
    cx.spawn(async (cx) => {
      const result = await this.mutate("add", [rest], { folder, identity: list?.identity, rawHash: list?.rawHash }, cx, due ? ["--due", due] : []);
      if (result) await this.refresh(cx);
    });
  }

  saveEdit(cx) {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    const { text, due } = takeDue(this.editInput.value().trim());
    const target = this.lists[e.identity];
    if (!target) return;
    cx.spawn(async (cx) => {
      const result = text
        ? await this.mutate("edit", [e.i + 1, text], target, cx, due ? ["--due", due] : [])
        : await this.mutate("rm", [e.i + 1], target, cx);
      if (result) await this.refresh(cx);
    });
  }

  render(cx) {
    const t = theme();
    const hereOk = Boolean(this.here && this.hereFolder);
    const hereIdentity = hereOk ? this.here.identity : null;
    const runningNow = hereOk ? this.running() : [];
    this.filter = this.mode === "here" && hereOk ? hereIdentity : null;
    const all = Object.values(this.lists).flatMap((list) => list.items.map((item, i) => ({ ...item, identity: list.identity, slug: list.slug, folder: list.folder ?? null, list, i, key: this.itemKey(list.identity, i) })));
    const open = all.filter((x) => !x.done), doneToday = all.filter((x) => x.done).sort((a, b) => (b.doneOn ?? "").localeCompare(a.doneOn ?? ""));
    const hereOpen = hereOk ? this.here.items.filter((x) => !x.done).length : 0;
    const shown = (items) => items.filter((x) => !this.filter || x.identity === this.filter);
    const dueKey = (x) => (x.due ? x.due.padEnd(16, " ") : "~");
    const list = shown(open).sort((a, b) => (b.identity === hereIdentity) - (a.identity === hereIdentity) || dueKey(a).localeCompare(dueKey(b)) || a.slug.localeCompare(b.slug) || a.i - b.i);
    const done = shown(doneToday);
    this.visible = [...list, ...done.slice(0, this.doneShown ?? 5)];
    const picks = this.picked();
    if (picks.length !== this.sel.size) { this.sel = new Map(picks.map((x) => [x.key, x.text])); if (!picks.length) this.unpick(); }
    this.sugs = this.typed && this.typed !== this.sugOff ? suggest(this.typed, this.projectChoices(t)) : [];
    if (this.sugAt >= this.sugs.length) this.sugAt = 0;

    const chip = (key, label, n, color, on, fn) => h_flex().id(`chip-${key}`).h(20).px(7).gap(4).flex_none().items_center().rounded(5).cursor_pointer()
        .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.raised))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { fn(); this.unpick(); cx.notify(); })
        .child(div().text_color(color ?? (on ? t.foreground : t.muted)).child(label))
        .when(n != null, (el) => el.child(div().text_color(t.dim).child(String(n))));

    const row = (x) => {
      const key = x.key, editing = this.editing?.identity === x.identity && this.editing.i === x.i, c = this.color(x.list, t);
      const on = this.sel.get(key) === x.text, hovered = this.hover === key;
      const meta = x.done ? (x.doneOn ? doneWords(x.doneOn) : "") : x.due ? dueWords(x.due) : "";
      const canAgent = x.identity === hereIdentity && !x.done && (runningNow.length > 0 || this.agentChoices.length > 0);
      return h_flex().id(`todo-${key}`).min_h(30).px(8).gap(8).items_center().rounded(8)
        .when(on, (el) => el.bg(t.accent + "38")).hover((s) => s.bg(on ? t.accent + "38" : t.hover))
        .on_click((e, cx) => { if (multi(e) && !editing && this.filter) this.pick(x, e, cx); })
        .on_hover((on, cx) => { this.hover = on ? key : this.hover === key ? null : this.hover; cx.notify(); })
        .child(div().id(`tick-${key}`).size(14).flex_none().rounded(7).border(1.5).cursor_pointer().border_color(c)
          .when(x.done, (el) => el.bg(c).flex().items_center().justify_center().child(svg("mods/workspace-chrome/check.svg").size(9).text_color(t.background)))
          .on_click((e, cx) => {
            if (multi(e) && this.filter) return;
            this.toggle(x, cx);
          }))
        .child(editing
          ? Input.new(this.editInput).flex_1().h(24).px(6).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground)
          : div().id(`text-${key}`).flex_1().min_w(0).text_size(13).line_height("18px").text_color(x.done ? t.dim : t.foreground).when(x.done, (el) => el.line_through())
            .when(!hovered, (el) => el.truncate()).when(hovered, (el) => el.whitespace_normal().py(5))
            .on_click((e, cx) => { if (e.click_count === 2 && !multi(e)) { this.editing = { identity: x.identity, i: x.i, text: x.text }; this.editInput.set_value(x.text + (x.due ? ` @${fmtDate(new Date(`${x.due.split(" ")[0]}T00:00:00`))}${x.due.includes(" ") ? ` ${fmtTime(x.due.split(" ")[1])}` : ""}` : "")); this.editInput.focus(); cx.notify(); } })
            .child(x.text))
        .when(Boolean(meta) && !editing && !(hovered && !x.done), (el) => el.child(div().flex_none().text_size(11).text_color(!x.done && overdue(x.due) ? t.ansi1 : t.dim).child(meta)))
        .when(!this.filter && !editing && !(hovered && !x.done), (el) => el.child(div().flex_none().max_w(110).truncate().text_right().text_size(11).text_color(c).child(this.listName(x.list))))
        .when((hovered || this.startFor === key) && !editing && canAgent, (el) => el.child(div().id(`start-${key}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .when(this.startFor === key, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => { this.startFor = this.startFor === key ? null : key; cx.notify(); })
          .child(svg("mods/over9k-todos/bot.svg").size(12).text_color(t.muted))))
        .when(hovered && !editing, (el) => el.child(div().id(`del-${key}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.raised)).on_click((_e, cx) => this.removeOne(x, cx))
          .child(svg("mods/workspace-chrome/x.svg").size(11).text_color(t.muted))));
    };

    const section = (id, label, n, open, toggleFn, right) => h_flex().id(`sec-${id}`).h(26).flex_none().mt(6).px(8).gap(7).items_center()
      .text_size(11).text_color(t.dim).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { toggleFn(); cx.notify(); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
      .child(div().child(label)).child(div().text_color(t.muted).child(String(n)))
      .child(div().flex_1())
      .when(Boolean(right) && open, (el) => el.child(right));

    const icon = (a, size = 13) => (a?.icon ? (a.tint ? svg(a.icon).size(size).flex_none().text_color(t.foreground) : image(a.icon).w(size).h(size).flex_none())
      : svg("mods/over9k-todos/bot.svg").size(size).flex_none().text_color(t.muted));
    const option = (id, fn, kids) => h_flex().id(id).h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer()
      .text_size(12).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { fn(cx); cx.notify(); }).children(kids);
    const starter = (x) => {
      const xs = [x].flat(), running = runningNow.slice(0, 4), known = this.agentChoices.slice(0, 6);
      const label = (text) => div().px(7).pt(4).pb(1).text_size(10.5).text_color(t.dim).child(text);
      return v_flex().relative().ml(30).mr(6).mb(6).p(3).gap(1).rounded(8).border_1().border_color(t.border).bg(t.popover)
        .child(div().id("starter-close").absolute().top(4).right(4).size(18).flex().items_center().justify_center().rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover)).tooltip("Close")
          .on_click((_e, cx) => { this.startFor = null; cx.notify(); })
          .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.muted)))
        .when(running.length > 0, (el) => el.child(label(running.length > 1 ? "Current conversations" : "Current conversation"))
          .children(running.map((agent) => option(`send-${agent.address}`, () => this.sendTo(agent, xs), [
            icon(agent.program, 13),
            div().flex_1().min_w(0).truncate().child(agentName(agent)),
            div().size(6).flex_none().rounded(3).bg(t[r.status] ?? t.idle),
          ]))))
        .when(known.length > 0, (el) => el.child(label("New conversation"))
          .children(known.map((agent) => option(`new-${agent.key}`, () => this.startAgent(agent, xs), [
            icon(agent, 13), div().flex_1().text_size(11.5).child(`Start ${agent.name}`),
          ]))))
        .when(!running.length && !known.length, (el) => el.child(div().px(7).py(5).text_size(11).text_color(t.dim).child("No local agent is available in this project. Install one in Herdr or open a running agent here.")));
    };

    const pickBar = () => {
      const open = picks.filter((x) => !x.done), identities = new Set(open.map((x) => x.identity));
      const allDone = picks.every((x) => x.done);
      const act = (id, icon, label, fn, color) => h_flex().id(id).h(24).px(6).gap(5).items_center().rounded(5).cursor_pointer().text_size(12)
        .flex_none()
        .text_color(color ?? t.muted).hover((s) => s.bg(t.hover).text_color(color ?? t.foreground))
        .on_click((_e, cx) => { fn(cx); cx.notify(); })
        .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none())).child(label);
      const canAgent = identities.size === 1 && open[0]?.identity === hereIdentity && (runningNow.length > 0 || this.agentChoices.length > 0);
      return v_flex().px(8).pb(4).gap(4)
        .child(v_flex().px(6).py(4).gap(2).rounded(8).bg(t.accent + "26")
          .child(h_flex().h(24).items_center()
            .child(div().flex_1().min_w(0).px(4).text_size(12).text_color(t.foreground).child(`${picks.length} selected`))
            .child(act("pick-clear", null, "Cancel", () => this.unpick(), t.dim)))
          .child(h_flex().flex_wrap().justify_between().gap(2).items_center()
          .child(act("pick-tick", "mods/workspace-chrome/check.svg", allDone ? "Mark not done" : "Mark done", (cx) => this.tickPicked(cx)))
          .when(canAgent, (el) => el.child(act("pick-send", "mods/over9k-todos/bot.svg", "Send to agent", () => { this.startFor = this.startFor === "sel" ? null : "sel"; })))
          .child(act("pick-del", "mods/workspace-chrome/x.svg", this.delArmed ? `Delete ${picks.length}? Click again` : "Delete", (cx) => {
            if (this.delArmed) { this.delArmed = false; return this.deletePicked(cx); }
            this.delArmed = true; cx.spawn(async (cx) => { await cx.sleep(3000); this.delArmed = false; cx.notify(); });
          }, this.delArmed ? t.ansi1 : null))))
        .when(this.startFor === "sel" && canAgent, (el) => el.child(starter(open).ml(0).mr(0).mb(0)));
    };
    const withStarter = (x) => [row(x), ...(this.startFor === x.key ? [starter(x)] : [])];

    const more = (id, label, fn) => div().id(id).px(5).py(2).rounded(4).cursor_pointer().text_size(11).text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { fn(); cx.notify(); }).child(label);
    const notice = this.error || this.hereError || (this.malformed.length ? `${this.malformed.length} list file${this.malformed.length === 1 ? "" : "s"} could not be read.` : null);
    const details = this.malformed.map((entry) => `${entry.file}: ${entry.error}`).join("\n");
    return v_flex().size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("To-do"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${open.length} open`))
        .child(div().flex_1()))
      .child(h_flex().flex_wrap().min_h(30).gap(2).px(8).pt(5).items_center().text_size(11.5)
        .when(hereOk, (el) => el.child(chip("here", this.name(this.hereFolder), hereOpen || null, this.color(this.here, t), Boolean(this.filter), () => this.setMode("here"))))
        .child(chip("all", "All", open.length, null, !this.filter, () => this.setMode("all"))))
      .when(Boolean(notice), (el) => el.child(div().id("todo-notice").mx(8).mb(4).px(8).py(5).rounded(6).bg(t.raised).text_size(11).text_color(t.muted).truncate().tooltip(details || notice).child(notice)))
      .child(v_flex().px(8).pt(4).pb(4)
        .on_key_down((e, cx) => {
          if (!this.sugs.length) return;
          if (e.key === "down") this.sugAt = (this.sugAt + 1) % this.sugs.length;
          else if (e.key === "up") this.sugAt = (this.sugAt + this.sugs.length - 1) % this.sugs.length;
          else if (e.key === "tab") return this.accept(cx);
          else if (e.key === "escape") this.sugOff = this.typed;
          else return;
          cx.notify();
        })
        .child(Input.new(this.input).h(30).px(9).rounded(8).bg(t.raised).text_size(13).text_color(t.foreground))
        .when(this.sugs.length > 0, (el) => el.child(v_flex().mt(3).p(3).rounded(7).border_1().border_color(t.border).bg(t.popover)
          .children(this.sugs.map((g, i) => h_flex().id(`sug-${i}`).h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer().text_size(12.5)
            .when(i === this.sugAt, (el) => el.bg(t.selected)).hover((x) => x.bg(t.hover))
            .on_click((_e, cx) => { this.sugAt = i; this.accept(cx); this.input.focus(); })
            .when(Boolean(g.color), (el) => el.child(div().size(6).flex_none().rounded(3).bg(g.color)))
            .child(div().flex_1().truncate().text_color(t.foreground).child(g.label))
            .when(Boolean(g.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(g.hint))))))))
      .when(picks.length > 0, (el) => el.child(pickBar()))
      .child(v_flex().id("todo-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(8)
        .children(list.flatMap(withStarter))
        .when(!list.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim)
          .child(this.filter ? "Nothing left here" : `Nothing to do. New ones go to ${this.hereFolder ? this.name(this.hereFolder) : "this project"}.`)))
        .when(done.length > 0, (el) => el
          .child(section("done", "Done", done.length, !this.doneFolded, () => { this.doneFolded = !this.doneFolded; },
            div().id("done-clear").px(5).rounded(4).cursor_pointer().text_color(this.clearArmed ? t.ansi1 : t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                if (!this.clearArmed) { this.clearArmed = true; cx.spawn(async (cx) => { await cx.sleep(3000); this.clearArmed = false; cx.notify(); }); }
                else { this.clearArmed = false; this.clearDone(done, cx); }
                cx.notify();
              })
              .child(this.clearArmed ? `Clear ${done.length}?` : "Clear")))
          .children(this.doneFolded ? [] : done.slice(0, this.doneShown ?? 5).map(row))
          .when(!this.doneFolded && done.length > 5, (el) => el.child(h_flex().mx(4).mt(2).gap(2)
            .when(done.length > (this.doneShown ?? 5), (el) => el.child(more("done-more", `Show ${Math.min(10, done.length - (this.doneShown ?? 5))} more`, () => { this.doneShown = (this.doneShown ?? 5) + 10; })))
            .when((this.doneShown ?? 5) > 5, (el) => el.child(more("done-less", "Show less", () => { this.doneShown = 5; })))))));
  }
}
