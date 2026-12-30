// `nmr thread follow` on the real engine: a session's text, tools, questions and the end of its turn as they happen, masked
// as thread_read masks; a reader that is stopped holds nothing up; Ctrl+C ends only the reader; a session that is killed
// and started again, or opened in a second process, is followed on with a fresh state; closed and unknown ones are refused.
import { start as spawn, launcherName } from "../lib.mjs";
import { join } from "node:path";
import { check, cleanEnv, equal, repoRoot } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, threadCommand, until } from "./thread-talks.mjs";

const key = `sk-ant-${"q".repeat(32)}`;
/** A running `nmr thread follow`, read line by line. */
export function follower(world, ...args) {
  const code = `import { main } from ${JSON.stringify(join(repoRoot, "src/admin/cli.ts"))}; await main(process.argv.slice(1), ${JSON.stringify(join(world.home, ".numaru"))});`;
  const [command, ...before] = process.env.NUMARU_E2E_PACKAGE ? [join(world.home, ".numaru", "bin", launcherName("nmr"))] : [process.execPath, "--input-type=module", "-e", code, "--"];
  const child = spawn(command, [...before, "thread", "follow", ...args, "--json"], { cwd: world.work, env: cleanEnv(world.home), stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  let raw = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    raw += chunk;
    const parts = raw.split("\n");
    raw = parts.pop();
    for (const part of parts) lines.push(JSON.parse(part));
  });
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((done) => child.once("close", (status, signal) => done({ status, signal })));
  return {
    child,
    lines,
    exited,
    events: () => lines.filter((line) => line.event !== undefined),
    result: () => lines.findLast((line) => line.kind !== undefined),
    kinds: () => lines.filter((line) => line.event !== undefined).map(({ event }) => event),
    stderr: () => stderr,
    text: () => lines.filter((line) => line.event === "text").map((line) => line.delta).join(""),
  };
}

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  const colour = [{ header: "Colour", question: "Which colour do you like?", options: [{ label: "Red" }, { label: "Blue" }] }];
  world.script([
    { match: "^work", toolCalls: [call("bash", { command: "sleep 1; echo WORKED" })] },
    { onTool: "bash", text: `The work is done. The key was ${key} and nobody saw it.\nSecond line.` },
    { match: "^choose", toolCalls: [call("ask", { questions: colour })] },
    { onTool: "ask", text: "chosen $RESULT" },
    { text: "ok" },
  ]);
  let alpha = await rpc(world, ["--name", "alpha"]);
  let second;
  try {
    await alpha.send("prompt", { message: "hello" });
    const id = await until("alpha listed", () => threadCommand(world, "list").threads.find(({ name, state }) => name === "alpha" && state === "idle")?.thread_id);

    // One turn as it happens: the reader comes first, the turn after it.
    const one = follower(world, "alpha");
    await until("the state comes first", () => one.lines.length > 0);
    equal([one.lines[0].event, one.lines[0].cause, one.lines[0].phase, one.lines[0].thread_id], ["state", "start", "idle", id], "the state at the start");
    await alpha.send("prompt", { message: "work" });
    const { status } = await one.exited;
    equal(status, 0, `ends with the turn: ${one.stderr()}`);
    const kinds = one.kinds();
    for (const kind of ["turn_start", "tool_start", "tool_end", "text", "turn_end"]) check(kinds.includes(kind), `${kind} in ${kinds}`);
    check(kinds.indexOf("tool_start") < kinds.indexOf("tool_end") && kinds.indexOf("tool_end") < kinds.lastIndexOf("text") && kinds.at(-1) === "turn_end", `in order: ${kinds}`);
    const tool = one.events().find(({ event }) => event === "tool_start");
    equal([tool.name, tool.args], ["bash", "sleep 1; echo WORKED"], "the tool with its argument");
    check(one.text().includes("The work is done. The key was [masked:provider-key] and nobody saw it.\nSecond line."), `the text, masked: ${one.text()}`);
    check(!JSON.stringify(one.lines).includes(key), "the key never leaves the session");
    const read = threadCommand(world, "read", "alpha");
    check(read.items.some(({ content }) => content.includes("[masked:provider-key]")), "as thread_read shows it");
    equal([one.result().kind, one.result().end, one.result().outcome], ["ok", "turn_ended", "completed"], "the result names how the turn ended");

    // A question that waits, and its answer.
    const asking = follower(world, "alpha");
    await until("the second reader is there", () => asking.lines.length > 0);
    const from = alpha.events.length;
    await alpha.send("prompt", { message: "choose" });
    const request = await alpha.wait((event) => event.type === "extension_ui_request" && event.method === "select", from);
    await until("the question shows", () => asking.events().some(({ event, open }) => event === "waiting" && open === 1));
    alpha.child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: request.id, value: "Blue" })}\n`);
    equal((await asking.exited).status, 0, "the reader ends with the turn");
    const waits = asking.events().filter(({ event }) => event === "waiting").map(({ open }) => open);
    equal(waits, [1, 0], "waiting, then answered");

    // A reader that is stopped holds the session up in nothing, and gets the rest when it goes on.
    const stopped = follower(world, "alpha");
    await until("the stopped reader is there", () => stopped.lines.length > 0);
    stopped.child.kill("SIGSTOP");
    const before = alpha.events.length;
    const began = Date.now();
    await alpha.send("prompt", { message: "work" });
    await alpha.wait((event) => event.type === "agent_settled", before);
    check(Date.now() - began < 15000, `the turn ended while the reader was stopped: ${Date.now() - began} ms`);
    stopped.child.kill("SIGCONT");
    equal((await stopped.exited).status, 0, "it reads on to the end of the turn");
    check(stopped.kinds().at(-1) === "turn_end", `the end came late: ${stopped.kinds()}`);

    // Ctrl+C ends the reader; the session goes on.
    const quitting = follower(world, "alpha");
    await until("the reader to stop is there", () => quitting.lines.length > 0);
    quitting.child.kill("SIGINT");
    equal((await quitting.exited).status, 130, "130 after Ctrl+C");
    equal(quitting.result().end, "cancelled", "the result says so");
    const after = alpha.events.length;
    await alpha.send("prompt", { message: "anything" });
    await alpha.wait((event) => event.type === "agent_settled", after);
    equal(threadCommand(world, "list").threads.find(({ thread_id }) => thread_id === id)?.state, "idle", "the session is unharmed");

    // Killed and started again, then opened in a second process, then closed: followed through all of it.
    const long = follower(world, "alpha", "--until-closed");
    await until("the long reader is there", () => long.lines.length > 0);
    alpha.child.kill("SIGKILL");
    await new Promise((done) => alpha.child.once("close", done));
    alpha = await rpc(world, ["--session", id]);
    await until("followed on after the restart", () => long.events().some(({ event, cause }) => event === "state" && cause === "restart"));
    second = await rpc(world, ["--session", id]);
    await until("followed into the second process", () => long.events().some(({ event, cause }) => event === "state" && cause === "taken_over"));
    const there = second.events.length;
    await second.send("prompt", { message: "anything" });
    await second.wait((event) => event.type === "agent_settled", there);
    await until("its turn shows", () => long.kinds().includes("turn_end"));
    await second.close();
    second = undefined;
    await until("back to the first process", () => long.events().filter(({ event }) => event === "state").length >= 4);
    check(long.result() === undefined, "still following while the session is open");
    await alpha.close();
    alpha = undefined;
    equal((await long.exited).status, 0, `ends when the session closes: ${long.stderr()}`);
    equal([long.result().end, long.result().reconnects >= 3], ["closed", true], `closed after ${long.result().reconnects} reconnects`);

    // Closed and unknown sessions are refused as thread_read refuses them.
    const closed = follower(world, id);
    equal([(await closed.exited).status, closed.result().error.code], [1, "not_resumable"], "a closed session");
    const unknown = follower(world, "nobody");
    equal([(await unknown.exited).status, unknown.result().error.code], [1, "not_found"], "an unknown one");
  } finally {
    await second?.close();
    await alpha?.close();
  }
}
