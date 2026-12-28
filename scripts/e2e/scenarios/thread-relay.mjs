// A chat bound to a session on the real engine, driven the way a connecting program does it: a person writes, the session
// reports to that chat and asks back, the answer reaches it as a message, and the completion is written when the work ends.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, custom, threadCommand, until } from "./thread-talks.mjs";

const relay = (args) => call("thread_report", args);

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.script([
    { match: "THREAD_MESSAGE.*STATUS", toolCalls: [call("tool_search", { query: "post progress to the chat", limit: 1 })] },
    {
      onTool: "tool_search",
      toolCalls: [relay({ kind: "milestone", text: "half way" }), relay({ kind: "completion", text: "all done" }), relay({ kind: "question", text: "Go on?", request_kind: "confirm" })],
    },
    { match: "THREAD_ANSWER.*yes", toolCalls: [relay({ kind: "report", text: "went on" })] },
    { onTool: "thread_report", text: "reported" },
    { text: "ok" },
  ]);
  const client = await rpc(world, ["--name", "worker"]);
  try {
    await until("the session is open", () => threadCommand(world, "list").threads[0]?.name === "worker");
    const place = ["--platform", "slack", "--account", "bot", "--chat", "C1"];
    const { binding } = threadCommand(world, "bind", "worker", ...place, "--thread", "T1");
    equal(threadCommand(world, "bind", "worker", ...place, "--thread", "T1").error.code, "binding_conflict", "a chat is bound once");
    // A second chat, so that a report has to know where it belongs.
    threadCommand(world, "bind", "worker", ...place, "--thread", "T2");
    const id = binding.binding_id;
    const event = ["send", "--binding", id, "STATUS please", "--idempotency-key", "evt-1", "--author-id", "U1", "--author-name", "Jane [Doe]"];
    equal(threadCommand(world, ...event).delivery.kind, "started", "the chat wakes the session");
    equal(threadCommand(world, ...event).deduplicated, true, "one event arrives once");
    const rows = await until("three reports", () => {
      const { rows } = threadCommand(world, "outbox", id);
      return rows.length === 3 && rows;
    });
    equal(rows.map(({ event }) => event), ["milestone", "question", "completion"], "in order, the completion last");
    equal(rows[2].outcome, "completed", "with how the work ended");
    const [written] = custom(client, "THREAD_MESSAGE");
    check(written.message.content.includes('author="Jane \\u005bDoe\\u005d" author_id="U1"'), `the person is named and cannot forge the header: ${written.message.content}`);
    equal(threadCommand(world, "ack", id, String(rows[0].cursor), "--provider-message-id", "m1").changed, true, "acknowledged");
    equal(threadCommand(world, "outbox", id).rows.length, 2, "and not handed out again");

    const { reply_token: token } = rows[1];
    equal(threadCommand(world, "answer", "--binding", id, "--token", token, "perhaps").error.code, "invalid_arguments", "yes or no");
    equal(threadCommand(world, "answer", "--binding", id, "--token", token, "yes", "--author-id", "U1", "--author-name", "Jane").kind, "ok", "answered");
    await until("the session hears the answer", () => custom(client, "THREAD_ANSWER").length === 1);
    equal(threadCommand(world, "answer", "--binding", id, "--token", token, "no").error.code, "already_answered", "once");
    const closed = threadCommand(world, "unbind", id, "--revision", "1");
    equal([closed.binding.status, closed.already_closed], ["detached", false], "closed");
    equal(threadCommand(world, "send", "--binding", id, "more").error.code, "binding_inactive", "nothing gets in any more");
  } finally {
    await client.close();
  }
  const dir = join(world.agentDir(), "gateway");
  check(existsSync(join(dir, "outbox.marker")), "programs can watch for reports");
  equal(statSync(join(dir, "gateway.sqlite")).mode & 0o077, 0, "nobody else can read the store");
}
