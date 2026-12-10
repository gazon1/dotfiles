// The format of Command Code: what the records of a session say, and what the
// Timeline shows of them.
//
// This part is pure: it takes the lines of a transcript and gives back the
// session and the turns, so that it can be tested without the app.
// docs/provider-contracts.md says what the format is: a session header, then
// the records of a tree. A turn is done when the answer is written, and a
// turn that is still running has no answer yet.
//
// The file itself is read by reader.js: this module knows nothing of bytes,
// offsets or files. A MiniMax transcript is another format, and it will need
// a module of its own: this one is Command Code's.

// The record that says which session a transcript is.
const SESSION = "session";

// One record of a transcript. A line that is not a record is not guessed at:
// it is left out.
export function record(line) {
  const text = (line ?? "").trim();
  if (!text) return null;
  let r;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  return r && typeof r === "object" ? r : null;
}

// The records of the lines of a transcript. A line that is not a record is
// left out, and does not hold back the lines after it.
export function records(lines) {
  const out = [];
  for (const line of lines ?? []) {
    const r = record(line);
    if (r) out.push(r);
  }
  return out;
}

// The session a transcript belongs to: its id, where it was started and when.
export function session(recs) {
  const head = (recs ?? []).find(r => r?.type === SESSION);
  return head
    ? { id: head.id ?? null, cwd: head.cwd ?? null, startedAt: head.timestamp ?? null }
    : { id: null, cwd: null, startedAt: null };
}

// Is this the transcript of a session? A file of the projects directory is
// not a session because it is there: its own records say so.
export function isSession(recs) {
  return (recs ?? []).some(r => r?.type === SESSION);
}

// The parts of the content of a message.
const parts = message => {
  const content = message?.content;
  return Array.isArray(content)
    ? content
    : typeof content === "string"
      ? [{ type: "text", text: content }]
      : [];
};

// The text of a message: its text parts, in the order they come. The text of
// a tool call and the text of the result of a tool are not the text of the
// message: they are not said by the person and not said by the model.
export function text(message) {
  return parts(message)
    .filter(p => p?.type === "text" && typeof p.text === "string")
    .map(p => p.text)
    .join("\n");
}

// The tool calls of a message. Command Code writes them the way Claude does
// (tool_use); the format that Pi uses calls them toolCall.
export function tools(message) {
  return parts(message).filter(p => p?.type === "tool_use" || p?.type === "toolCall").length;
}

// Is the message the result of a tool call? The result is not a question of
// the person and not an answer of the model: it is the answer of the tool.
// Command Code writes the result of a tool call as a message of the person
// that holds the result of the tool in it; the format that Pi uses writes it
// as a record of its own. Both are the answer of the tool, and neither of
// them is a question.
const isResult = message =>
  message?.role === "tool" || parts(message).some(p => p?.type === "tool_result" || p?.type === "toolResult");

// Does the record begin a turn? A turn begins with the question of the
// person: the answer of the model, the call of a tool and the result of a
// tool are not a question, and they do not begin one.
export function startsTurn(rec) {
  if (rec?.type !== "message") return false;
  const message = rec.message ?? {};
  if (message.role !== "user") return false;
  return !isResult(message);
}

// The branch of the tree that is alive: the path from the last record to the
// root of it. The other branches are not shown: their answers were not given
// to this conversation, and a history that never was is not shown as one.
const branch = recs => {
  const entries = (recs ?? []).filter(r => r && typeof r === "object" && r.type !== SESSION);
  if (!entries.length) return [];
  // Every record with its id and the id of the record it answers. A record
  // without an id continues the record before it: nothing else is known of
  // it.
  const nodes = [];
  let prev = null;
  entries.forEach((r, i) => {
    const id = r.id != null ? String(r.id) : `#${i}`;
    // A record says which record it answers. A parentId of null says that
    // the record is a root of the tree: it has no parent, and it is not the
    // child of the record before it. A record that says nothing at all
    // about its parent continues the record before it: there is nothing else
    // to say about it.
    const parent = "parentId" in r ? (r.parentId == null ? null : String(r.parentId)) : prev;
    nodes.push({ rec: r, id, parent });
    prev = id;
  });
  // The record that is named last is the one that is named.
  const byId = new Map();
  for (const node of nodes) byId.set(node.id, node);
  // The path from the last record to the root: the records that answer each
  // other. A record that is its own ancestor does not hang the panel.
  const path = [];
  const seen = new Set();
  let cur = nodes[nodes.length - 1];
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parent != null ? byId.get(cur.parent) : null;
  }
  path.reverse();
  return path;
};

// The turns of a session: the question, the answer that came after it, and
// what that answer says about itself.
//
// The records of a transcript are a tree: every record says which record it
// answers. The turns are the questions of the branch that is alive, and the
// answers that descend from them.
//
// The result of a tool call is not a turn: it is the answer of the tool, and
// it belongs to the turn whose model called the tool.
export function turns(recs) {
  const out = [];
  let turn = null;
  // The model of the session: a record that says which model it is changes
  // it for the answers that come after it.
  let model = null;
  for (const node of branch(recs)) {
    const r = node.rec;
    const type = r?.type;
    if (type === "model_change") {
      model = r.model ?? model;
      continue;
    }
    // An effort that was changed and a compaction of the context are said:
    // they are not the question of the person and not the answer of the
    // model, and they do not break the chain of the records.
    if (type === "effort_change" || type === "compaction") continue;
    // The result of a tool call, when it is a record of its own.
    if (type === "tool_result" || type === "toolResult") continue;
    // The call of a tool, when it is a record of its own: it is counted as the
    // tool of the turn whose model called it, and it is not an answer.
    if (type === "tool_use" || type === "toolCall" || type === "tool_call") {
      if (turn) turn.tools += 1;
      continue;
    }
    if (type !== "message") continue;
    const message = r.message ?? {};
    const role = message.role;
    if (role === "user") {
      if (isResult(message)) {
        // The result of a tool call: it belongs to the turn whose model
        // called the tool, and it is not a question. Its text is the text of
        // the tool, and it is not mixed into the answer of the model.
        continue;
      }
      const body = text(message);
      turn = { question: body, answer: "", tools: 0, askedAt: r.timestamp ?? null, answeredAt: null, model: null, usage: null };
      out.push(turn);
      continue;
    }
    if (role !== "assistant") continue;
    if (!turn) {
      // An answer whose question was not read: it is a turn of its own.
      turn = { question: "", answer: "", tools: 0, askedAt: null, answeredAt: null, model: null, usage: null };
      out.push(turn);
    }
    // Several records of the model may answer one question: the model that
    // works in steps writes a record of its own for each of them, and the
    // records that answer one question are the answer of that question.
    // The text of them is said in the order of the records, and the calls of
    // the tools and the results of them are not mixed into it.
    const body = text(message);
    if (body) turn.answer = turn.answer ? turn.answer + "\n" + body : body;
    turn.tools += tools(message);
    turn.model = r.model ?? model ?? turn.model;
    if (r.usage) turn.usage = r.usage;
    turn.answeredAt = r.timestamp ?? turn.answeredAt;
  }
  return out;
}

// The interface of the adapter of the format: what the panel asks of the
// format of a session. Command Code is the only provider there is for now,
// and this is the whole of what is asked of it.
export const adapter = {
  parseRecords: records,
  buildTurns: turns,
  getSessionMetadata: session,
  startsTurn,
  isSession,
  usage,
  // The type of the record that says that a file is a session. The helper
  // that reads the files is told which one to look for, and it does not
  // know the format of a session by itself.
  sessionMarker: SESSION,
};

// What one turn says of itself: the model that answered, the tokens it used
// and what it cost. A field that is not there is left out, not guessed.
export function usage(turn) {
  const u = turn?.usage;
  if (!u || typeof u !== "object") return null;
  const number = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    input: number(u.inputTokens),
    output: number(u.outputTokens),
    cacheRead: number(u.cacheReadTokens),
    cacheWrite: number(u.cacheWriteTokens),
    cost: number(u.costUsd),
  };
}

// The name of a project, as the folder of the session says it.
export function project(cwd) {
  if (!cwd) return null;
  const parts = cwd.split("/").filter(Boolean);
  return parts.length ? parts.at(-1) : "/";
}
