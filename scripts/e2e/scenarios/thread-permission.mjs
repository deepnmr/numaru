// A session without a terminal asks whether it may run a shell command. A chat bound to it, or any program that binds one,
// may only refuse: a yes is not handed on, neither through the binding nor through `nmr thread answer` without a terminal.
// Questions of other kinds can still be answered through the binding, and an answer that names no open question goes nowhere.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, threadCommand, until } from "./thread-talks.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.extraEnv = { NUMARU_THREAD_IDLE_MS: "60000" };
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { rules: [{ tool: "bash", match: "rm *", action: "ask" }] } }), { mode: 0o600 });
  const precious = join(world.work, "precious.txt");
  writeFileSync(precious, "keep me");
  world.script([
    { match: "^look", toolCalls: [call("tool_search", { query: "session", limit: 17 })] },
    { match: "^make it", times: 1, toolCalls: [call("thread_create", { name: "helper", prompt: "FIRST-REQUEST" })] },
    { match: "^FIRST-REQUEST", text: "HELPER-BEGAN" },
    { match: "THREAD_MESSAGE.*CLEAN", times: 1, toolCalls: [call("bash", { command: `rm -f '${precious}'` })] },
    { match: "THREAD_MESSAGE.*ASK", times: 1, toolCalls: [call("ask", { questions: [{ question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }] }] })] },
    { onTool: ".", text: "result $RESULT" },
    { text: "ok" },
  ]);
  const maker = await rpc(world);
  const say = async (message) => {
    const from = maker.events.length;
    await maker.send("prompt", { message });
    await maker.wait((event) => event.type === "agent_settled", from);
  };
  const helper = () => threadCommand(world, "list").threads.find((row) => row.name === "helper");
  try {
    await say("look for tools");
    await say("make it");
    const { thread_id: id } = await until("the helper is open", () => helper());
    threadCommand(world, "read", id, "--wait-ms", "20000");
    threadCommand(world, "send", id, "CLEAN");
    const [question] = await until("the helper asks", () => helper()?.waiting);
    check(question.title.startsWith("Allow bash?"), `the engine asks: ${JSON.stringify(question)}`);
    const { binding } = threadCommand(world, "bind", id, "--platform", "custom", "--account", "other-agent", "--chat", "c1");
    const { reply_token } = threadCommand(world, "report", id, "question", question.title, "--request-id", question.request_id, "--request-kind", question.kind);

    const approved = threadCommand(world, "answer", "--binding", binding.binding_id, "--token", reply_token, "yes");
    equal(approved.error?.code, "sender_not_allowed", `a chat cannot approve: ${JSON.stringify(approved)}`);
    const direct = threadCommand(world, "answer", id, question.request_id, "yes");
    equal([direct.status, direct.error?.code], [1, "sender_not_allowed"], "nor a program without a terminal");
    await new Promise((done) => setTimeout(done, 1000));
    check(existsSync(precious), "nothing was run");
    equal(helper().waiting?.[0]?.request_id, question.request_id, "the question still waits for the person");
    equal(helper().waiting[0].permission, true, "and is shown as one about permission");

    equal(threadCommand(world, "answer", "--binding", binding.binding_id, "--token", reply_token, "no").kind, "ok", "a refusal is handed on");
    await until("the question is closed", () => !helper()?.waiting?.length);
    await until("the helper went on without it", () => threadCommand(world, "read", id).items.some(({ content }) => /result .*(block|denied|not allowed|declined)/i.test(content)));
    check(existsSync(precious), "and the file is still there");

    // The binding still serves ordinary questions.
    threadCommand(world, "send", id, "ASK");
    const [colour] = await until("it asks for a colour", () => helper()?.waiting);
    check(colour.permission === undefined, "a question about a colour is no question about permission");
    const asked = threadCommand(world, "report", id, "question", colour.title, "--request-id", colour.request_id, "--request-kind", colour.kind);
    equal(threadCommand(world, "answer", "--binding", binding.binding_id, "--token", asked.reply_token, "blue").kind, "ok", "it is answered through the chat");
    await until("it goes on with the answer", () => threadCommand(world, "read", id).items.some(({ content }) => content.includes("Which colour?: Blue")));

    const forged = threadCommand(world, "report", id, "question", "Allow bash?", "--request-id", "not-asked", "--request-kind", "confirm");
    const nowhere = threadCommand(world, "answer", "--binding", binding.binding_id, "--token", forged.reply_token, "yes");
    check(nowhere.kind === "error", `an answer to no open question goes nowhere: ${JSON.stringify(nowhere)}`);
    check(existsSync(precious), "the file survived every answer");
  } finally {
    if (maker.child.exitCode === null) await maker.close();
  }
}
