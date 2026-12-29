// Two sessions without a terminal on the real engine that close when they rest and wake each other with their messages: each
// answers the one that wrote after the other has closed, five times, and the last one only says so. Then both rest for good:
// nothing starts them again. A session that ran in another program is not started by a message, and neither is any once
// the setting thread.wake is off.
import { equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, threadCommand, until } from "./thread-talks.mjs";

const THREAD_MESSAGE_TO_BETA = 'THREAD_MESSAGE[\\s\\S]*"PING to (\\w+)"';
const ANSWER = "THREAD_MESSAGE [^\\n]*actor=(\\w+) [^\\n]*hop=[1-5]\\]";
const settings = { kibitzer: { enabled: false }, memory: { facts: { enabled: false } } };
export default async function scenario(world) {
  world.settings(settings);
  world.extraEnv = { NUMARU_THREAD_IDLE_MS: "1500" };
  world.script([
    { match: "^look", toolCalls: [call("tool_search", { query: "session", limit: 19 })] },
    { match: "^make (\\w+)", toolCalls: [call("thread_create", { name: "$1", prompt: "FIRST-REQUEST" })] },
    { match: "^FIRST-REQUEST", text: "READY" },
    { match: "^start", toolCalls: [call("thread_send", { thread: "alpha", message: "PING to beta" })] },
    // A session that was started again has to look for the tools anew. It waits until the one it answers has closed.
    ...[THREAD_MESSAGE_TO_BETA, ANSWER].map((match) => ({ match, toolCalls: [call("tool_search", { query: "message another session", limit: 19 }), call("bash", { command: "sleep 3; printf 'answer=%s' $1" })] })),
    { match: "^answer=(\\w+)$", onTool: "^tool_search", toolCalls: [call("thread_send", { thread: "$1", message: "PING" })] },
    { match: "THREAD_MESSAGE [^\\n]*hop=6\\]", text: "NOTHING-MORE-TO-SAY" },
    { onTool: ".", text: "result $RESULT" },
    { text: "ok" },
  ]);
  const maker = await rpc(world);
  const say = async (message) => {
    const from = maker.events.length;
    await maker.send("prompt", { message });
    await maker.wait((event) => event.type === "agent_settled", from);
  };
  const open = () => threadCommand(world, "list").threads.filter((row) => row.surface === "hosted");
  const messages = () => threadCommand(world, "read", "alpha").items.length + threadCommand(world, "read", "beta").items.length;
  try {
    await say("look for tools");
    await say("make alpha");
    await say("make beta");
    await until("both rest and close", () => open().length === 0);

    await say("start");
    await until("the last one has nothing more to say", () => threadCommand(world, "read", "alpha").items.concat(threadCommand(world, "read", "beta").items).some(({ content }) => content === "NOTHING-MORE-TO-SAY"));
    await until("both close again", () => open().length === 0);
    const sends = ["alpha", "beta"].flatMap((name) => threadCommand(world, "read", name, "--limit", "200").items.filter(({ role, content }) => role === "tool" && content.includes('"delivery_id"')));
    equal(sends.length, 5, `five answers: ${JSON.stringify(sends.map(({ content }) => content.slice(0, 160)))}`);
    equal(sends.filter(({ content }) => content.includes('"woken":true')).length, 5, "each one started the other again");
    const settled = messages();
    await new Promise((done) => setTimeout(done, 8000));
    equal([open().length, messages()], [0, settled], "and nothing starts them once neither has anything to say");

    // A session of another program is not started; with the setting off, none is.
    const { thread_id: makerId } = threadCommand(world, "list").threads.find((row) => row.surface === "program");
    await maker.close();
    const program = threadCommand(world, "send", makerId, "hello");
    equal([program.delivery.kind, program.woken], ["queued_offline", undefined], "the maker ran in another program");
    await new Promise((done) => setTimeout(done, 3000));
    equal(threadCommand(world, "list").threads, [], "nothing runs");
    const alphaId = threadCommand(world, "read", "alpha").thread_id;
    world.settings({ ...settings, thread: { wake: false } });
    const off = threadCommand(world, "send", alphaId, "are you there?");
    equal([off.delivery.kind, off.woken], ["queued_offline", undefined], "the setting keeps it closed");
    await new Promise((done) => setTimeout(done, 3000));
    equal(open().length, 0, "it stays closed");
    world.settings(settings);
    const on = threadCommand(world, "send", alphaId, "now?");
    equal(on.woken, true, "with the setting on, a message from a shell starts it");
    await until("it reads both", () => threadCommand(world, "read", alphaId).items.filter(({ content }) => content.includes("now?") || content.includes("are you there?")).length >= 1);
  } finally {
    if (maker.child.exitCode === null) await maker.close();
  }
}
