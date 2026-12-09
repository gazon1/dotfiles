// A deliberately small date language shared by the panel. Storage is always
// YYYY-MM-DD or YYYY-MM-DD HH:MM; locale only affects display, never parsing.
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
// A weekday is a weekday when the whole word says so: "mon" and "monday" are
// Monday, "monitor" and "monkey" are ordinary words of a task.
const WEEKDAYS = new Map(DAYS.flatMap((day, index) => [[day, index], [DAY_NAMES[index], index]]));
const PARTS = { morning: "09:00", noon: "12:00", midday: "12:00", afternoon: "14:00", evening: "18:00", tonight: "20:00", eod: "17:00" };
const pad = (n) => String(n).padStart(2, "0");
const startOf = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const plusDays = (date, days) => { const next = new Date(date); next.setDate(next.getDate() + days); return next; };

export function validStorageDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?$/.exec(String(value ?? ""));
  if (!match) return false;
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  const h = match[4] === undefined ? null : Number(match[4]);
  const min = match[5] === undefined ? null : Number(match[5]);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return false;
  if (h == null) return true;
  return h >= 0 && h < 24 && min >= 0 && min < 60;
}

function readTime(value, loose = false) {
  const word = String(value ?? "").toLowerCase().replace(/\s+/g, "").replace(/([ap])\.m\.?$/, "$1m");
  if (PARTS[word]) return PARTS[word];
  let match = /^(\d{1,2}):(\d{2})([ap]m?)?$/.exec(word);
  if (match) {
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const suffix = match[3];
    if (suffix) {
      if (hour > 12 || hour === 0) return null;
      if (hour === 12) hour = 0;
      if (suffix[0] === "p") hour += 12;
    } else if (hour > 23) return null;
    return minute < 60 ? `${pad(hour)}:${pad(minute)}` : null;
  }
  match = /^(\d{1,2})([ap]m?)?$/.exec(word);
  if (!match) return null;
  let hour = Number(match[1]);
  const suffix = match[2];
  if (suffix) {
    if (hour > 12 || hour === 0) return null;
    if (hour === 12) hour = 0;
    if (suffix[0] === "p") hour += 12;
  } else if (loose) {
    if (hour > 23) return null;
    if (hour >= 1 && hour <= 7) hour += 12;
  } else if (hour < 13 || hour > 23) return null;
  return `${pad(hour)}:00`;
}

function weekday(token, now) {
  const wanted = WEEKDAYS.get(token);
  if (wanted === undefined) return null;
  const today = startOf(now);
  return plusDays(today, (wanted - today.getDay() + 7) % 7 || 7);
}

function readWhen(token, now) {
  const word = String(token ?? "").toLowerCase();
  const today = startOf(now);
  const current = now.getHours() * 60 + now.getMinutes();
  if (word === "tonight") return { date: today, at: PARTS.tonight };
  const at = readTime(word);
  if (at) {
    const minutes = Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
    return { date: minutes <= current ? plusDays(today, 1) : today, at };
  }
  if (word === "today") return { date: today, at: null };
  if (["tomorrow", "tmr", "tmrw", "tom"].includes(word)) return { date: plusDays(today, 1), at: null };
  if (PARTS[word]) return { date: today, at: PARTS[word] };
  if (word === "nextweek") return { date: plusDays(today, (1 - today.getDay() + 7) % 7 || 7), at: null };
  if (word === "eom") return { date: new Date(today.getFullYear(), today.getMonth() + 1, 0), at: null };
  const day = weekday(word, now);
  if (day) return { date: day, at: null };
  let match = /^in(\d+)(m|h|d|w)$/.exec(word);
  if (match) {
    const amount = Number(match[1]);
    if (match[2] === "m" || match[2] === "h") {
      const date = new Date(now.getTime() + amount * (match[2] === "h" ? 3600000 : 60000));
      return { date: startOf(date), at: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
    }
    return { date: plusDays(today, amount * (match[2] === "d" ? 1 : 7)), at: null };
  }
  match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
  if (match) {
    if (!validStorageDate(word)) return null;
    return { date: new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])), at: null };
  }
  return null;
}

function looksLikeDate(word) {
  return /^\d{4}-/.test(word) || looksLikeTime(word);
}

function looksLikeTime(word) {
  return /^\d{1,2}$/.test(word) || /^\d{1,2}:\d{2}$/.test(word) || /^\d{1,2}(?:am|pm)$/i.test(word);
}

// The first @word is a due expression when it is one of the supported forms.
// matched:true also reports an invalid explicit date instead of treating it as text.
export function takeDue(text, now = new Date()) {
  for (const head of text.matchAll(/(?:^|\s)@(\S+)/g)) {
    const word = head[1].toLowerCase();
    const when = readWhen(word, now);
    if (!when) {
      if (looksLikeTime(word)) return { text, due: null, matched: true, error: `Invalid due time: ${word}` };
      if (looksLikeDate(word)) return { text, due: null, matched: true, error: `Invalid due date: ${word}` };
      continue;
    }
    let end = head.index + head[0].length;
    let at = when.at;
    const following = /^\s+(\S+)/.exec(text.slice(end));
    if (!at && following) {
      const parsed = readTime(following[1], true);
      if (parsed) { at = parsed; end += following[0].length; }
      else if (looksLikeTime(following[1])) return { text, due: null, matched: true, error: `Invalid due time: ${following[1]}` };
    }
    const rest = (text.slice(0, head.index) + " " + text.slice(end)).replace(/\s+/g, " ").trim();
    const due = at ? `${dayKey(when.date)} ${at}` : dayKey(when.date);
    return { text: rest, due, matched: true };
  }
  return { text, due: null, matched: false };
}

function formatDate(date, withYear = false) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) }).format(date);
}

function formatTime(value) {
  const [hour, minute] = value.split(":").map(Number);
  const date = new Date(2000, 0, 1, hour, minute);
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date);
}

function relativeWords(value, now, done) {
  const [day, at] = value.split(" ");
  const date = new Date(`${day}T00:00:00`);
  const diff = Math.round((date - startOf(now)) / 86400000);
  const base = diff === 0 ? (done && at ? formatTime(at) : "today") : diff === 1 ? "tomorrow" : diff === -1 ? "yesterday" : day && (diff > 1 && diff < 7 || diff < 0 && diff > -7) ? DAYS[date.getDay()] : formatDate(date, date.getFullYear() !== now.getFullYear());
  return done && diff === 0 && at ? base : at ? `${base} ${formatTime(at)}` : base;
}

export const dueWords = (due, now = new Date()) => relativeWords(due, now, false);
export const doneWords = (doneOn, now = new Date()) => relativeWords(doneOn, now, true);

// Editing has three due states: untouched, set, and explicitly removed.
export function dueEditArgs(matched, due, hadDue) {
  if (matched) return ["--due", due ?? ""];
  return hadDue ? ["--due", ""] : [];
}

export function overdue(due, now = new Date()) {
  const date = due.includes(" ") ? new Date(due.replace(" ", "T")) : new Date(`${due}T23:59:59`);
  return date < now;
}

function hint(word, now) {
  const when = readWhen(word, now);
  if (!when) return null;
  const diff = Math.round((when.date - startOf(now)) / 86400000);
  const day = diff === 0 ? "today" : diff === 1 ? "tomorrow" : formatDate(when.date);
  return `${day}${when.at ? ` ${formatTime(when.at)}` : ""}`;
}

// Project suggestions stay in main; this is only the small, deterministic date
// vocabulary offered after @.
export function dateSuggestions(value, now = new Date()) {
  const last = /(\S*)$/.exec(value)[1];
  const lower = last.toLowerCase();
  if (lower.startsWith("@")) {
    const want = lower.slice(1);
    if (/(?:^|\s)@\S+\s+\S*$/.test(value) && /^\d/.test(want)) {
      return ["09:00", "12:00", "15:00", "18:00"].filter((time) => time.startsWith(want)).map((time) => ({ insert: time, label: time, hint: "" }));
    }
    const words = ["today", "tomorrow", "tonight", "nextweek", "eom", ...DAYS, ...DAY_NAMES, "09:00", "12:00", "15:00", "18:00"];
    return words.filter((word) => word.startsWith(want)).slice(0, 7).map((word) => ({ insert: `@${word}`, label: word, hint: hint(word, now) ?? "" }));
  }
  const following = /(?:^|\s)@\S+\s+(\S*)$/.exec(value);
  if (following && /^\d/.test(following[1])) {
    return ["09:00", "12:00", "15:00", "18:00"].filter((time) => time.startsWith(following[1])).map((time) => ({ insert: time, label: time, hint: "" }));
  }
  return [];
}
