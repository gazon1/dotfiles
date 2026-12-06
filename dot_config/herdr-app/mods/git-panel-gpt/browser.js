// The browser session of a worktree, and the link of a ChatGPT conversation.
//
// Nothing here touches the app or the browser: it runs under `node`, and the panel asks it
// before anything is awaited, so the session and the link are fixed for the whole review.

// The name of the browser session of a worktree: a short readable part, and a hash of the
// whole path. The last two segments alone are not enough: two worktrees of different
// projects can end with the same ones ("project-a/worktree", "project-b/worktree"), and
// then the review of one lands in the tab of the other.
export function sessionName(root) {
  const path = canonical(root);
  const parts = path.split("/").filter(Boolean);
  const prefix = (parts.slice(-2).join("-") || "main").replace(/[^\w.-]+/g, "-");
  return `git-panel-${prefix}-${hash(path)}`;
}

// The path as one name: no trailing slash, no doubled ones.
function canonical(root) {
  return String(root ?? "").replace(/\/{2,}/g, "/").replace(/\/+$/, "");
}

// A short hash of a text, the same every time: what makes the session name unique.
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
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

// The link of a conversation, built from its id: what is opened is never a stored string.
export function conversationUrl(id) {
  return `https://chatgpt.com/c/${id}`;
}
