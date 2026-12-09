// What the panel may send a task to. Locality comes from the space that owns
// the pane, not from the spelling of an address.

function under(folder, root) {
  if (!folder || !root) return false;
  const a = folder.replace(/\/+$/, "");
  const b = root.replace(/\/+$/, "");
  return a === b || a.startsWith(`${b}/`);
}

export async function runningIn(agents, panes, spaces, folder, identityOf, canonicalize = async (value) => value) {
  if (!folder) return [];
  let root;
  try { root = await identityOf(folder); } catch { return []; }
  const spaceByTab = new Map(spaces.flatMap((space) => (space.tabs ?? []).map((tab) => [tab.id, space])));
  const found = [];
  for (const agent of agents) {
    const pane = panes.find((entry) => entry.terminal === agent.address);
    const space = pane && spaceByTab.get(pane.tab);
    if (!pane?.cwd || !space || space.machine) continue;
    let cwd, other;
    try { cwd = await canonicalize(pane.cwd); other = await identityOf(pane.cwd); } catch { continue; }
    if (root.git ? other.git && other.identity === root.identity : under(cwd, root.identityPath ?? root.identity)) found.push(agent);
  }
  return found;
}

export function agentName(agent) {
  return agent?.tab_name || agent?.pane_name || agent?.program?.name || "Agent";
}

// Delivery is successful only after Herdr accepts the send. Focusing is a
// separate best-effort step and cannot turn a failed send into a success.
export async function sendToAgent({ agent, prompt, send, focus }) {
  const result = await send(agent.address, prompt);
  if (!result || result.code !== 0) throw new Error((result?.stderr || result?.stdout || "Herdr rejected the send.").trim());
  let warning = null;
  try { await focus(agent.address); } catch (error) { warning = `Sent, but focus failed: ${error?.message ?? error}`; }
  return { warning };
}

// run() is synchronous in Herdr. Calling it may throw; only then is launch a failure.
export function launchAgent({ launch, args }) {
  launch(args);
}

export function taskPrompt(items) {
  const xs = [items].flat();
  if (!xs.length) return "";
  const due = (item) => (item.due ? ` (due ${item.due})` : "");
  const leaveOpen = "Leave this item open. This agent environment has not been verified to have the local task command; do not claim the task was marked done.";
  if (xs.length === 1) return `Work on this one to-do and only this one: ${xs[0].text}${due(xs[0])}\n\n${leaveOpen}`;
  return `Work on these to-dos and only these:\n\n${xs.map((item, index) => `${index + 1}. ${item.text}${due(item)}`).join("\n")}\n\n${leaveOpen}`;
}
