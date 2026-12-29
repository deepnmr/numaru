// A session without a terminal on the real engine: made by another session, outlives it, works by the skill it was given,
// can be renamed and stopped, answers through a chat what it asks, copies a conversation, and ends when it has nothing to do.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, threadCommand, until } from "./thread-talks.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.extraEnv = { NUMARU_THREAD_IDLE_MS: "10000" };
  const skill = join(world.agentDir(), "skills", "night-shift");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: night-shift\ndescription: Works at night.\n---\n\nSKILL-BODY-MARKER\n");
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { rules: [{ tool: "bash", match: "*", action: "allow" }] } }), { mode: 0o600 });
  world.script([
    { match: "^look", toolCalls: [call("tool_search", { query: "session", limit: 17 })] },
    { match: "^make it", toolCalls: [call("thread_create", { name: "helper", skills: ["night-shift"], prompt: "FIRST-REQUEST", model: "script/third", reasoning: "low" })] },
    { match: "^copy it", toolCalls: [call("thread_create", { name: "copy", fork_from: "helper" })] },
    { match: "^make a tree", toolCalls: [call("thread_create", { name: "tree", worktree: { branch: "night/work" } })] },
    { match: "^rename it", toolCalls: [call("thread_rename", { thread: "helper", name: "night helper" })] },
    { match: "^think", toolCalls: [call("thread_set_reasoning", { thread: "helper", level: "max" })] },
    { match: "^stop it", toolCalls: [call("thread_interrupt", { thread: "night helper" })] },
    { match: "^FIRST-REQUEST[^]*session that opened this one", text: "HELPER-BEGAN" },
    { match: "THREAD_MESSAGE.*WORK", text: "HELPER-WORKED" },
    { match: "THREAD_MESSAGE.*LONG", toolCalls: [call("bash", { command: "sleep 60" })] },
    { match: "THREAD_MESSAGE.*BACKGROUND", times: 1, toolCalls: [call("bg_run", { command: "sleep 127.5", title: "long sleep" })] },
    { onTool: "^bg_run", toolCalls: [call("bash", { command: "sleep 60" })] },
    { match: "THREAD_MESSAGE.*ASK", toolCalls: [call("ask", { questions: [{ question: "Which colour?", options: [{ label: "Red" }, { label: "Blue", description: "calm" }] }] })] },
    { onTool: "^(thread_|ask|bash|tool_search)", text: "result $RESULT" },
    { text: "ok" },
  ]);
  const maker = await rpc(world);
  const say = async (message) => {
    const from = maker.events.length;
    await maker.send("prompt", { message });
    await maker.wait((event) => event.type === "agent_settled", from);
    return JSON.stringify(maker.events.slice(from));
  };
  const helper = (name = "helper") => threadCommand(world, "list").threads.find((row) => row.name === name);
  try {
    await say("look for tools");
    const made = await say("make it");
    check(made.includes("requested_skills"), `the session was made: ${made.slice(-1500)}`);
    const { thread_id: id, surface, model, thinking } = helper();
    equal([surface, model, thinking], ["hosted", "script/third", "low"], "it has no terminal, and the model and level asked for");
    const begun = threadCommand(world, "read", id, "--wait-ms", "20000");
    equal(begun.wait.outcome, "settled", "its first turn ends");
    check(begun.items.some(({ content }) => content === "HELPER-BEGAN"), `it began with the request it was made for: ${JSON.stringify(begun.items)}`);
    equal(threadCommand(world, "send", "helper", "WORK").delivery.kind, "started", "it starts on its first message");
    await until("it works", () => threadCommand(world, "read", id).items.some(({ content }) => content === "HELPER-WORKED"));
    check(world.modelLog().some((row) => row.kind === "system" && row.systemPrompt.includes("SKILL-BODY-MARKER")), "it follows the skill");
    check((await say("make it")).includes("name_conflict"), "a name is taken once");
    check((await say("think")).includes("thinking_level_unsupported"), "the model has its say about the level");
    check((await say("copy it")).includes("copy"), "a copy starts");
    check(threadCommand(world, "read", "copy").items.some(({ content }) => content === "HELPER-WORKED"), "with the conversation so far");
    const copy = helper("copy").thread_id;
    equal(threadCommand(world, "close", "copy"), { status: 0, kind: "ok", thread_id: copy, closed: true, reason: "closed", dropped_deliveries: [], background: [], deduplicated: false }, "the copy is closed");
    await until("the copy has ended", () => helper("copy") === undefined);

    // A session in a worktree of its own, listed with the others its maker opened.
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: world.work, encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(world.work, "README"), "here\n");
    git("add", "README");
    git("commit", "-q", "-m", "first");
    check((await say("make a tree")).includes("night/work"), "the session is made in a worktree");
    const everywhere = () => threadCommand(world, "list", "--all-scope").threads;
    const tree = everywhere().find((row) => row.name === "tree");
    equal(execFileSync("git", ["branch", "--show-current"], { cwd: tree.cwd, encoding: "utf8" }).trim(), "night/work", "on its own branch");
    const makerId = everywhere().find((row) => row.surface === "program").thread_id;
    equal(threadCommand(world, "list", "--children-of", makerId).threads.map(({ name }) => name).sort(), ["helper", "tree"], "the sessions its maker opened");
    const closedTree = threadCommand(world, "close", tree.thread_id, "--all-scope");
    equal(closedTree.closed, true, `the worktree session is closed: ${JSON.stringify(closedTree)}`);
    await until("it has ended", () => !everywhere().some((row) => row.name === "tree"));
    await say("rename it");
    await until("the new name shows", () => helper("night helper"));

    threadCommand(world, "send", id, "LONG");
    await until("it is busy", () => helper("night helper").state === "mid_turn");
    await say("stop it");
    await until("it was stopped", () => helper("night helper").state === "idle");

    // What the turn started in the background stops with it.
    const sleeping = () => spawnSync("pgrep", ["-f", "sleep 127.5"]).status === 0;
    threadCommand(world, "send", id, "BACKGROUND");
    await until("it works with a command in the background", () => sleeping() && helper("night helper").state === "mid_turn");
    const interrupted = threadCommand(world, "interrupt", id);
    equal([interrupted.interrupted, interrupted.background.map(({ title, kind }) => [title, kind])], [true, [["long sleep", "job"]]], "the command is named");
    await until("the command has ended", () => !sleeping());
    await until("the turn has ended", () => helper("night helper").state === "idle");

    // What it asks can be answered from a chat.
    const { binding } = threadCommand(world, "bind", id, "--platform", "custom", "--account", "bot", "--chat", "c1");
    threadCommand(world, "send", id, "ASK");
    const [question] = await until("it asks", () => helper("night helper").waiting);
    equal(question.kind, "select", "the form of the question is known");
    const { reply_token } = threadCommand(world, "report", id, "question", question.title, "--request-id", question.request_id, "--request-kind", question.kind);
    equal(threadCommand(world, "answer", "--binding", binding.binding_id, "--token", reply_token, "green").error.code, "invalid_arguments", "only an option is an answer");
    equal(threadCommand(world, "answer", "--binding", binding.binding_id, "--token", reply_token, "blue").kind, "ok", "the answer arrives");
    await until("it goes on with the answer", () => threadCommand(world, "read", id).items.some(({ content }) => content.includes("Which colour?: Blue")));
    equal(threadCommand(world, "answer", "--binding", binding.binding_id, "--token", reply_token, "red").error.code, "already_answered", "once");

    // It outlives its maker and ends by itself.
    await maker.close();
    check(helper("night helper") !== undefined, "the maker is gone, the session is not");
    await until("the idle sessions end", () => threadCommand(world, "list").threads.length === 0);
    const later = threadCommand(world, "send", id, "later");
    equal([later.delivery.kind, later.woken], ["queued_offline", true], "and a message starts it again");
    await until("it reads the message", () => threadCommand(world, "read", id).items.some(({ role, content }) => role === "assistant" && content.includes("later")));
    equal(threadCommand(world, "close", id).closed, true, "until it is closed");
    await until("it has ended", () => threadCommand(world, "list").threads.length === 0);
  } finally {
    if (maker.child.exitCode === null) await maker.close();
  }
}
