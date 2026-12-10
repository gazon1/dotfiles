// The format of Command Code: what the records of a session say, and what the
// Timeline shows of them. The fixtures are the sanitized transcripts of the
// data contract (docs/provider-contracts.md).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSession, project, records, session, turns, usage } from "../../dot_config/herdr-app/mods/over9k-prompts/commandcode.js";
import { reader } from "../../dot_config/herdr-app/mods/over9k-prompts/reader.js";

const fixture = name => readFileSync(new URL(`./fixtures/providers/${name}`, import.meta.url), "utf8");
const recs = text => records(text.split("\n").filter(Boolean));
const line = r => JSON.stringify(r) + "\n";

test("a finished session is read: the session, the question and the answer", () => {
  const r = recs(fixture("commandcode-session-completed.jsonl"));
  const s = session(r);
  assert.equal(s.id, "00000000-0000-4000-8000-000000000001");
  assert.equal(s.cwd, "/home/example/project");
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Summarize the README");
  assert.equal(turns_[0].answer, "The README explains the project and its test command.");
  assert.equal(turns_[0].model, "example-model");
});

test("a file that says that it is a session is a session", () => {
  assert.equal(isSession(recs(fixture("commandcode-session-completed.jsonl"))), true);
  // A file of the projects directory is not a session because it is there.
  assert.equal(isSession(recs(line({ type: "message", id: "m", message: { role: "user", content: [] } }))), false);
  assert.equal(isSession([]), false);
});

test("a turn that has not finished has no answer, and no numbers are guessed for it", () => {
  const turns_ = turns(recs(fixture("commandcode-session-incomplete.jsonl")));
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Run the test suite");
  assert.equal(turns_[0].answer, "");
  assert.equal(turns_[0].tools, 0);
  assert.equal(usage(turns_[0]), null);
});

test("a turn that worked in steps keeps the text of the answer and counts the tools", () => {
  const r = recs(
    line({ type: "message", id: "u", timestamp: "2026-01-02T10:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    line({ type: "message", id: "a1", timestamp: "2026-01-02T10:00:02.000Z", model: "m", message: { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "tool_use", id: "t1", name: "read", input: {} }] }, usage: { inputTokens: 10, outputTokens: 1 } }) +
    line({ type: "message", id: "a2", timestamp: "2026-01-02T10:00:03.000Z", model: "m", message: { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "write", input: {} }, { type: "text", text: "It is done." }] }, usage: { inputTokens: 20, outputTokens: 5 } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "It is done.");
  assert.equal(turns_[0].tools, 2);
  // The numbers of the answer that came last, not a sum over the turn.
  assert.equal(usage(turns_[0]).input, 20);
  assert.equal(usage(turns_[0]).output, 5);
});

test("the result of a tool call is not a turn of its own", () => {
  const r = recs(fixture("commandcode-session-tools.jsonl"));
  const turns_ = turns(r);
  // The question, the call of the tool, the result of it and the answer are
  // one turn: the result of a tool is the answer of the tool.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "What is in the README?");
  assert.equal(turns_[0].answer, "The README says the project has a test command.");
  assert.equal(turns_[0].tools, 1);
  // The text of the tool is not the text of the answer.
  assert.ok(!turns_[0].answer.includes("test command.\n"));
});

test("the format that Pi uses is read the same way: a call and a result of a tool are one turn", () => {
  // The call of a tool is a part of the message of the model (toolCall), and
  // the result of it is a record of its own (toolResult). Both are the turn
  // of the question they answer.
  const r = recs(fixture("commandcode-session-pi-tools.jsonl"));
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "What is in the README?");
  assert.equal(turns_[0].answer, "The README says the project has a test command.");
  // The call of the tool is counted, and the text of its result is not the
  // text of the answer.
  assert.equal(turns_[0].tools, 1);
  assert.ok(!turns_[0].answer.includes("# Project"));
});

test("a model that stops in the middle shows what it said and the tools it used", () => {
  // The turn was interrupted: the model said something and called a tool, and
  // there is no final answer.
  const r = recs(
    line({ type: "message", id: "u", parentId: null, message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "u", message: { role: "assistant", content: [{ type: "text", text: "I will look at the file." }, { type: "tool_use", id: "t1", name: "read", input: {} }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "I will look at the file.");
  assert.equal(turns_[0].tools, 1);
});

test("the text of a tool is not the text of the answer, even when it is written in one", () => {
  // The result of a tool that carries text of its own is the text of the
  // tool: it is not a question of the person, and it does not begin a turn.
  const r = recs(
    line({ type: "message", id: "u", parentId: null, message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "u", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read", input: {} }] } }) +
    line({ type: "message", id: "t1", parentId: "a1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "the content of the file" }] }, { type: "text", text: "the content of the file" }] } }),
  );
  const turns_ = turns(r);
  // There is one turn, and it is the turn of the question.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "");
  assert.equal(turns_[0].tools, 1);
});

test("the format that Pi uses is read as well", () => {
  const r = recs(
    line({ type: "message", id: "u", parentId: null, message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "u", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "shell", arguments: {} }] } }) +
    line({ type: "message", id: "t1", parentId: "a1", message: { role: "user", content: [{ type: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "the output of the tool" }] }] } }) +
    line({ type: "message", id: "a2", parentId: "t1", message: { role: "assistant", content: [{ type: "text", text: "It is done." }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "It is done.");
  assert.equal(turns_[0].tools, 1);
});

test("the result of a tool that is a record of its own is not an answer", () => {
  const r = recs(
    line({ type: "message", id: "u", parentId: null, message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "u", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "read", input: {} }] } }) +
    line({ type: "toolResult", id: "r1", parentId: "a1", toolUseId: "t1", content: [{ type: "text", text: "the output of the tool" }] }) +
    line({ type: "message", id: "a2", parentId: "r1", message: { role: "assistant", content: [{ type: "text", text: "It is done." }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "It is done.");
  assert.equal(turns_[0].tools, 1);
});

test("the records that are not messages do not break the chain", () => {
  const r = recs(fixture("commandcode-session-records.jsonl"));
  const turns_ = turns(r);
  // The model that was changed, the effort and the compaction are between the
  // question and the answer: the chain is whole.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Start over");
  assert.equal(turns_[0].answer, "The first attempt.\nThe second attempt.");
  // The model that was changed is the model of the answer that came after it.
  assert.equal(turns_[0].model, "model-two");
  // The summary of the compaction is not the answer of the person.
  assert.ok(!turns_[0].answer.includes("A summary"));
});

test("what a turn says of itself is read, and a field that is not there is left out", () => {
  const u = usage(turns(recs(fixture("commandcode-session-completed.jsonl")))[0]);
  assert.equal(u.input, 1200);
  assert.equal(u.output, 42);
  assert.equal(u.cacheRead, 300);
  assert.equal(u.cacheWrite, 0);
  assert.equal(u.cost, 0.0012);
});

test("a line that is not a record is left out, and does not hold back the lines after it", () => {
  const r = recs('{"type":"session","id":"x","cwd":"/tmp/p"}\nnot json at all\n{"type":"message","id":"m","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}\n');
  assert.equal(r.length, 2);
  assert.equal(turns(r)[0].question, "hi");
});

test("a line that is not whole yet waits for the rest of it", () => {
  const whole = '{"type":"message","id":"m","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}';
  // The file is read as it grows: a line that is not whole waits for the
  // rest of it.
  const r = reader();
  r.feed(whole.slice(0, 40));
  assert.equal(r.lines.length, 0);
  r.feed(whole.slice(40) + "\n");
  assert.equal(r.lines.length, 1);
  const parsed = records(r.lines);
  assert.equal(parsed.length, 1);
  assert.equal(turns(parsed)[0].question, "hello");
});

test("the project of a session is the folder it was started in", () => {
  assert.equal(project("/home/example/project"), "project");
  assert.equal(project(null), null);
});

test("an answer belongs to the question it answers, not to the question before it in the file", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "first" }] } }) +
    line({ type: "message", id: "u2", parentId: null, message: { role: "user", content: [{ type: "text", text: "second" }] } }) +
    // The answer says which message it answers: the first one.
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the answer to the first" }] } }),
  );
  const turns_ = turns(r);
  // The answer is of the first question: the second one is another branch,
  // and the branch that is alive is the one of the last record.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "first");
  assert.equal(turns_[0].answer, "the answer to the first");
});

test("a model that works in steps answers the question it was asked", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "first step" }] } }) +
    line({ type: "message", id: "a2", parentId: "a1", message: { role: "assistant", content: [{ type: "text", text: "second step" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].answer, "first step\nsecond step");
});

test("a message that answers itself does not hang the panel", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "do it" }] } }) +
    // The answer is its own ancestor: the tree is broken, and the answer has
    // no question of its own. It is a turn of its own.
    line({ type: "message", id: "a1", parentId: "a1", message: { role: "assistant", content: [{ type: "text", text: "an answer" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "");
  assert.equal(turns_[0].answer, "an answer");
});

test("two answers that answer each other do not hang the panel", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "do it" }] } }) +
    line({ type: "message", id: "a1", parentId: "a2", message: { role: "assistant", content: [{ type: "text", text: "first" }] } }) +
    line({ type: "message", id: "a2", parentId: "a1", message: { role: "assistant", content: [{ type: "text", text: "second" }] } }),
  );
  const turns_ = turns(r);
  // The two answers answer each other: neither of them has a question, and
  // they are a turn of their own.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].answer, "first\nsecond");
});

test("a message without an id is a turn all the same", () => {
  const r = recs(
    line({ type: "message", message: { role: "user", content: [{ type: "text", text: "no id" }] } }) +
    line({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "an answer" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "no id");
  assert.equal(turns_[0].answer, "an answer");
});

test("a message whose text is not a list of parts keeps its text", () => {
  const r = recs(
    line({ type: "message", id: "u1", message: { role: "user", content: "plain text" } }) +
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: { type: "text", text: "an answer" } } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_[0].question, "plain text");
  // A content that is not a list of parts has no text: nothing is guessed.
  assert.equal(turns_[0].answer, "");
});

test("two messages with the same id: the last one is the one that is named", () => {
  const r = recs(
    line({ type: "message", id: "u1", message: { role: "user", content: [{ type: "text", text: "first" }] } }) +
    line({ type: "message", id: "u1", message: { role: "user", content: [{ type: "text", text: "second" }] } }) +
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the answer" }] } }),
  );
  const turns_ = turns(r);
  // The answer names the message that is named last.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "second");
  assert.equal(turns_[0].answer, "the answer");
});

test("an answer whose question was not read is not put under another question", () => {
  const r = recs(
    // The file is read from its end: the question that was asked before was
    // not read, and the answer says whose parent it is.
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "first" }] } }) +
    line({ type: "message", id: "a1", parentId: "u0", message: { role: "assistant", content: [{ type: "text", text: "the answer to the question that was not read" }] } }),
  );
  const turns_ = turns(r);
  // The answer is a turn of its own, and the question that was read is of
  // another branch.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "");
  assert.equal(turns_[0].answer, "the answer to the question that was not read");
});

// The tree of a session: the branches of it, and the one that is alive.
const tree = [
  line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "the question" }] } }),
  line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the first answer" }] } }),
  line({ type: "message", id: "a2", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the other answer" }] } }),
];

test("the answers of two branches are not one answer", () => {
  const turns_ = turns(recs(tree.join("")));
  // The branch that is alive is the branch of the last record: the other
  // answer was not given to this conversation.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "the question");
  assert.equal(turns_[0].answer, "the other answer");
});

test("a question that was asked again is a question of its own", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "the question" }] } }) +
    line({ type: "message", id: "u2", parentId: "u1", message: { role: "user", content: [{ type: "text", text: "the same question" }] } }) +
    line({ type: "message", id: "a2", parentId: "u2", message: { role: "assistant", content: [{ type: "text", text: "the answer to it" }] } }),
  );
  const turns_ = turns(r);
  // The question that was asked again is asked in the branch that is alive,
  // and the answer belongs to it.
  assert.equal(turns_.length, 2);
  assert.equal(turns_[0].question, "the question");
  assert.equal(turns_[0].answer, "");
  assert.equal(turns_[1].question, "the same question");
  assert.equal(turns_[1].answer, "the answer to it");
});

test("the last record says which branch is alive", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "the question" }] } }) +
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the first answer" }] } }) +
    line({ type: "message", id: "a2", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the other answer" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].answer, "the other answer");
  // The other branch is not shown: it is not the conversation that is alive.
  assert.ok(!turns_[0].answer.includes("the first answer"));
});

test("the call of a tool that is a record of its own is counted as a tool", () => {
  const r = recs(
    line({ type: "message", id: "u", parentId: null, message: { role: "user", content: [{ type: "text", text: "Do it" }] } }) +
    // The call of the tool is a record of its own, and not a part of the
    // message of the model that called it.
    line({ type: "tool_use", id: "c1", parentId: "u", name: "read", input: {} }) +
    line({ type: "message", id: "a1", parentId: "c1", message: { role: "assistant", content: [{ type: "text", text: "It is done." }] } }),
  );
  const turns_ = turns(r);
  // The tool is counted, and the answer is the answer of the model.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "Do it");
  assert.equal(turns_[0].answer, "It is done.");
  assert.equal(turns_[0].tools, 1);
});

test("a record whose parent is null is a root of the tree, and not the child of the record before it", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "first" }] } }) +
    // The second question is a root of the tree too: it does not continue the
    // first one, and it is not a part of the branch of it.
    line({ type: "message", id: "u2", parentId: null, message: { role: "user", content: [{ type: "text", text: "second" }] } }),
  );
  const turns_ = turns(r);
  // The branch that is alive is the branch of the last record: the first
  // question is a root of another branch, and it is not shown with it.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "second");
});

test("the answers of two roots are not one answer", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "first" }] } }) +
    line({ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "the answer to the first" }] } }) +
    line({ type: "message", id: "u2", parentId: null, message: { role: "user", content: [{ type: "text", text: "second" }] } }) +
    line({ type: "message", id: "a2", parentId: "u2", message: { role: "assistant", content: [{ type: "text", text: "the answer to the second" }] } }),
  );
  const turns_ = turns(r);
  // The branch that is alive is the one of the last root: the answer of the
  // other root is not shown with it.
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "second");
  assert.equal(turns_[0].answer, "the answer to the second");
});

test("a record that says nothing about its parent continues the record before it", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "do it" }] } }) +
    // The record says nothing about its parent: it continues the record
    // before it, and it is not a root of the tree.
    line({ type: "message", id: "a1", message: { role: "assistant", content: [{ type: "text", text: "it is done" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "do it");
  assert.equal(turns_[0].answer, "it is done");
});

test("a root of the tree and the records of a tool beside it are not one turn", () => {
  const r = recs(
    line({ type: "message", id: "u1", parentId: null, message: { role: "user", content: [{ type: "text", text: "do it" }] } }) +
    // The call of the tool says nothing about its parent: it continues the
    // question before it.
    line({ type: "tool_use", id: "c1", name: "read", input: {} }) +
    line({ type: "message", id: "a1", parentId: "c1", message: { role: "assistant", content: [{ type: "text", text: "it is done" }] } }) +
    // The second question is a root of the tree: the branch that is alive is
    // the one of it, and the tool of the other branch is not in it.
    line({ type: "message", id: "u2", parentId: null, message: { role: "user", content: [{ type: "text", text: "something else" }] } }),
  );
  const turns_ = turns(r);
  assert.equal(turns_.length, 1);
  assert.equal(turns_[0].question, "something else");
  assert.equal(turns_[0].answer, "");
  assert.equal(turns_[0].tools, 0);
});
