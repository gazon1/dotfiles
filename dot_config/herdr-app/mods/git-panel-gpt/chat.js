// The chat of a pull request, kept in the browser's own storage: the next review of that
// pull request continues there, instead of starting a new chat every time.
//
// A link is worth a week, and only while the pull request it belongs to is open: a closed
// or merged one has nothing left to review, and its chat is forgotten.

export const WEEK = 7 * 24 * 60 * 60 * 1000;
// The key of the storage: namespaced and versioned, so that another mod cannot take it.
export const KEY = "git-panel-gpt.chats.v1";
// The key of the deletions: a chat that was forgotten stays forgotten, also in the
// other copies of the panel.
export const GONE_KEY = "git-panel-gpt.gone.v1";

// The chat of one pull request, or of a branch when there is no pull request yet.
export function chatKey(repo, pr, branch) {
  if (!repo) return null;
  if (pr?.number) return `${repo}#${pr.number}`;
  return branch ? `${repo}@${branch}` : null;
}

// The identity of a repository: the host and the name. Two servers may have the
// same owner/repo - GitHub Enterprise does - and their chats must not be each
// other's, so the host is part of the name.
export function repoId(repo) {
  if (!repo) return null;
  if (typeof repo === "string") return repo;
  const name = typeof repo.name === "string" ? repo.name : "";
  if (!name) return null;
  const host = hostOf(repo.url);
  return host ? `${host}/${name}` : name;
}

// The host of an address, when the address can be read. The address is read as
// text: the runtime of the mods has no URL of its own to ask.
const hostOf = (url) => {
  if (!url) return null;
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(String(url));
  return m ? m[1].toLowerCase() : null;
};

// What one chat is: { url, at, repo, pr, branch }. Anything else is not a chat.
export function chatOf(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const { url, at, repo, pr, branch } = entry;
  if (typeof url !== "string" || !url) return null;
  return {
    url,
    at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    repo: typeof repo === "string" ? repo : null,
    pr: typeof pr === "number" && Number.isFinite(pr) ? pr : null,
    branch: typeof branch === "string" ? branch : null,
  };
}

// The chat of that key, when the record says so: a key alone proves nothing,
// the record must name the same repository and the same pull request (or the
// same branch) as the key does. A record that says otherwise is not this
// chat, and is not continued.
export function chatOfKey(entry, key) {
  const chat = chatOf(entry);
  if (!chat || !key) return null;
  const text = String(key);
  const hash = text.lastIndexOf("#");
  if (hash > 0) {
    const number = Number(text.slice(hash + 1));
    return chat.repo === text.slice(0, hash) && chat.pr === number ? chat : null;
  }
  const at = text.lastIndexOf("@");
  if (at > 0) {
    return chat.repo === text.slice(0, at) && chat.branch === text.slice(at + 1) ? chat : null;
  }
  return null;
}

// The chats as they are kept: what is a chat survives, and a value that is not what it
// should be is nothing at all (a damaged store, another program's leftovers).
export function readChats(storage, key = KEY) {
  const out = {};
  let text = null;
  try { text = storage?.getItem(key); } catch { return out; }
  if (!text) return out;
  let value = null;
  try { value = JSON.parse(text); } catch { return out; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [id, entry] of Object.entries(value)) {
    const chat = chatOf(entry);
    if (chat) out[id] = chat;
  }
  return out;
}

// Two copies of the chats put together: for a chat that is in both, the newer one wins.
export function mergeChats(a, b) {
  const out = {};
  for (const [id, entry] of Object.entries(a ?? {})) {
    const chat = chatOf(entry);
    if (chat) out[id] = chat;
  }
  for (const [id, entry] of Object.entries(b ?? {})) {
    const chat = chatOf(entry);
    if (!chat) continue;
    const was = out[id];
    if (!was || chat.at >= was.at) out[id] = chat;
  }
  return out;
}

// The chats that were forgotten, and when they were forgotten.
export function readGone(storage, key = GONE_KEY) {
  let text = null;
  try { text = storage?.getItem(key); } catch { return {}; }
  if (!text) return {};
  let value = null;
  try { value = JSON.parse(text); } catch { return {}; }
  const out = {};
  // A store that is not a store (an array, a number, a leftover of another
  // program) says nothing: there is nothing to remember.
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [id, at] of Object.entries(value)) {
    if (typeof at === "number" && Number.isFinite(at)) out[id] = at;
  }
  return out;
}

// Two copies of the deletions put together: for a chat deleted in both, the newer
// deletion wins.
export function mergeGone(a, b) {
  const out = { ...(a ?? {}) };
  for (const [id, at] of Object.entries(b ?? {})) {
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    if (!(id in out) || at >= out[id]) out[id] = at;
  }
  return out;
}

// The chats that were not forgotten: a deletion wins over a chat that is older
// than it, and loses over a chat that came after it.
export function applyGone(chats, gone) {
  const out = {};
  for (const [id, entry] of Object.entries(chats ?? {})) {
    const chat = chatOf(entry);
    if (!chat) continue;
    const at = gone?.[id];
    // A deletion wins over a chat that is not newer than it; a chat made after
    // the deletion is a new one.
    if (typeof at === "number" && at >= chat.at) continue;
    out[id] = chat;
  }
  return out;
}

// The chats that are worth keeping: at most a week old, and only for a pull request that is
// still open (or a branch that is still there). `openPrs` is the whole list of the open pull
// requests of the repository, or null when it is not known: a list that was cut short says
// nothing about the pull requests outside it. `mergedPrs` are the pull requests known to be
// merged. `branches` are the branches that are still there, or null when not known.
// Nothing is forgotten on a guess.
export function pruneChats(chats, o = {}) {
  const { now = Date.now(), week = WEEK, repo = null, openPrs = null, mergedPrs = null, branches = null } = o;
  const out = {};
  for (const [id, entry] of Object.entries(chats ?? {})) {
    const chat = chatOf(entry);
    if (!chat) continue;
    if (now - chat.at > week) continue;
    if (repo && chat.repo === repo) {
      if (chat.pr != null) {
        if (mergedPrs?.includes(chat.pr)) continue;
        if (openPrs && !openPrs.includes(chat.pr)) continue;
      } else if (chat.branch && branches && !branches.includes(chat.branch)) continue;
    }
    out[id] = chat;
  }
  return out;
}
