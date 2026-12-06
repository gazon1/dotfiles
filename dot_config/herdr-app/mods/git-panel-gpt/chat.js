// The chat of a pull request, kept in the browser's own storage: the next review of that
// pull request continues there, instead of starting a new chat every time.
//
// A link is worth a week, and only while the pull request it belongs to is open: a closed
// or merged one has nothing left to review, and its chat is forgotten.

export const WEEK = 7 * 24 * 60 * 60 * 1000;

// The chat of one pull request, or of a branch when there is no pull request yet.
export function chatKey(repo, pr, branch) {
  if (!repo) return null;
  if (pr?.number) return `${repo}#${pr.number}`;
  return branch ? `${repo}@${branch}` : null;
}

// The id of a ChatGPT conversation: https://chatgpt.com/c/<id>.
export function conversationId(url) {
  return /\/c\/([0-9a-f-]{8,})/i.exec(url ?? "")?.[1] ?? null;
}

// The chats that are worth keeping: at most a week old, and only for a pull request that is
// still open (or a branch that is still there). `openPrs` and `branches` are null when
// they are not known: nothing is forgotten on a guess.
export function pruneChats(chats, o = {}) {
  const { now = Date.now(), week = WEEK, repo = null, openPrs = null, branches = null } = o;
  const out = {};
  for (const [key, entry] of Object.entries(chats ?? {})) {
    if (!entry?.url) continue;
    if (now - (entry.at ?? 0) > week) continue;
    if (repo && entry.repo === repo) {
      if (entry.pr && openPrs && !openPrs.includes(entry.pr)) continue;
      if (!entry.pr && entry.branch && branches && !branches.includes(entry.branch)) continue;
    }
    out[key] = entry;
  }
  return out;
}
