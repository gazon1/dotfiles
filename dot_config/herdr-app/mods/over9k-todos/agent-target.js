// What the panel may send a task to. Everything here is generic Herdr data:
// a local address, a pane folder, and a program the person picked.

export function local(address) {
  return typeof address === "string" && address.length > 0 && !address.includes("/");
}

function under(folder, root) {
  if (!folder || !root) return false;
  const a = folder.replace(/\/+$/, "");
  const b = root.replace(/\/+$/, "");
  return a === b || a.startsWith(`${b}/`);
}

export function runningIn(agents, panes, folder) {
  if (!folder) return [];
  return agents.filter((agent) => local(agent.address)).filter((agent) => {
    const pane = panes.find((entry) => entry.terminal === agent.address);
    return under(pane?.cwd, folder);
  });
}

export function agentName(agent) {
  return agent?.tab_name || agent?.pane_name || agent?.program?.name || "Agent";
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// commandFor returns an exact command only after the caller has tested that the
// installed CLI and its project path work. Without one, the prompt says nothing
// was claimed done and leaves the task open.
export function taskPrompt(items, commandFor = null) {
  const xs = [items].flat();
  if (!xs.length) return "";
  const due = (item) => (item.due ? ` (due ${item.due})` : "");
  const instructions = xs.map((item) => {
    const command = commandFor?.(item) ?? null;
    return command
      ? `When this is finished and verified, run exactly:\n\`${command}\`\nThat command is what marks it done; do not claim it is done before then. If your container, sandbox or machine cannot reach that host-local path, leave the item open and report the limitation.`
      : "Leave this item open. The local task command is not available in this environment; do not claim the task was marked done.";
  });
  if (xs.length === 1) return `Work on this one to-do and only this one: ${xs[0].text}${due(xs[0])}\n\n${instructions[0]}`;
  return `Work on these to-dos and only these:\n\n${xs.map((item, index) => `${index + 1}. ${item.text}${due(item)}`).join("\n")}\n\n${instructions.join("\n\n")}`;
}
