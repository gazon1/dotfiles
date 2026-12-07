// The browser session of a worktree, and the link of a ChatGPT conversation.
//
// Nothing here touches the app or the browser: it runs under `node`, and the panel asks it
// before anything is awaited, so the session and the link are fixed for the whole review.

// The name of the browser session of a worktree: a short readable part, and a hash of the
// whole path. The last two segments alone are not enough: two worktrees of different
// projects can end with the same ones ("project-a/worktree", "project-b/worktree"), and
// then the review of one lands in the tab of the other.
//
// The name is short on purpose: it becomes a socket path, and a socket path that is
// longer than the system allows is not a session at all. The hash carries the identity,
// the readable part is only for the eye.
export function sessionName(root) {
  const path = canonical(root);
  const parts = path.split("/").filter(Boolean);
  const prefix = (parts.slice(-2).join("-") || "main").replace(/[^\w.-]+/g, "-").slice(0, 16) || "main";
  return `git-panel-${prefix}-${hash(path)}`;
}

// The path as one name: no trailing slash, no doubled ones.
function canonical(root) {
  return String(root ?? "").replace(/\/{2,}/g, "/").replace(/\/+$/, "");
}

// A hash of a text, the same every time: what makes the session name unique. Two of
// them: 64 bits of the path, so that two worktrees do not share a session.
function hash(text) {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b, 33) ^ c >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

// The id of a ChatGPT conversation, when the link is one: exactly https://chatgpt.com, and
// the path /c/<id>. Anything else is not a conversation, and opens nothing.
// The link is taken apart by hand, so that what is opened can be checked in any runtime.
export function conversationId(url) {
  const found = /https:\/\/[^\s"'<>]+/.exec(String(url ?? ""));
  if (!found) return null;
  const at = /^https:\/\/chatgpt\.com(\/[^\s?#]*)/.exec(found[0]);
  if (!at) return null;
  return /^\/c\/([0-9a-f-]{8,})$/i.exec(at[1])?.[1] ?? null;
}

// The link of a conversation, built from its id: what is opened is never a stored
// string. The id is checked here too, so that no caller can build a link out of
// anything else; a wrong id opens nothing.
export function conversationUrl(id) {
  const conversation = /^([0-9a-f][0-9a-f-]{7,})$/i.exec(String(id ?? "").trim());
  return conversation ? `https://chatgpt.com/c/${conversation[1]}` : null;
}

// The tabs of a browser session, as chrome-use lists them in JSON: every tab with its id,
// its label and its address. A label is what the panel gives a tab of its own.
export function parseTabs(text) {
  const out = [];
  const value = json(text);
  for (const tab of value?.data?.tabs ?? []) {
    const id = typeof tab?.tabId === "string" ? tab.tabId : null;
    if (!id) continue;
    out.push({ id, url: typeof tab.url === "string" ? tab.url : "", label: typeof tab.label === "string" ? tab.label : null });
  }
  return out;
}

// The id of the tab a command opened, as the answer of chrome-use says it.
export function tabId(text) {
  const id = json(text)?.data?.tabId;
  return typeof id === "string" && id ? id : null;
}

// The answer of chrome-use, in JSON: one line of it, and nothing else.
function json(text) {
  try { return JSON.parse(String(text || "").trim().split("\n").at(-1)); } catch { return null; }
}

// The label of the tab of a pull request: it says which pull request the tab is for, so
// that two pull requests never share one tab. The hash at the end keeps two pull requests
// of long names apart: the name alone is cut short. Chrome-use takes letters, digits,
// a dash and an underscore only, so the name of the pull request is made of those.
export function tabLabel(key) {
  const text = String(key ?? "");
  const slug = text.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  return `herdr-${slug || "chat"}-${hash(text).slice(0, 8)}`;
}

// The tab of this pull request: the one with its label, when it is still there.
export function tabLabelled(tabs, label) {
  if (!label) return null;
  return (tabs || []).find((t) => t.label === label) || null;
}
