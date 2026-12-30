// Two sessions on the real engine that talk: started from idle, taken into a running turn or queued behind it, kept for a
// closed session and delivered once at its next start, read by the other side, and answered by a message back. A session that is
// open twice gets its messages where it was opened last.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { check, cleanEnv, equal, repoRoot, launcherName } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export const call = (name, args) => ({ name, arguments: args });
/** `nmr thread` without an installation, or that of the installed package (NUMARU_E2E_PACKAGE). */
export function threadCommand(world, ...args) {
  const code = `import { main } from ${JSON.stringify(join(repoRoot, "src/admin/cli.ts"))}; await main(process.argv.slice(1), ${JSON.stringify(join(world.home, ".numaru"))});`;
  const [command, ...before] = process.env.NUMARU_E2E_PACKAGE ? [join(world.home, ".numaru", "bin", launcherName("nmr"))] : [process.execPath, "--input-type=module", "-e", code, "--"];
  const run = spawnSync(command, [...before, "thread", ...args, "--json"], { cwd: world.work, env: cleanEnv(world.home), encoding: "utf8" });
  check(run.stdout.trim().split("\n").length === 1, `one JSON line: ${run.stdout}${run.stderr}`);
  equal(run.stderr, "", "nothing on stderr");
  return { status: run.status, ...JSON.parse(run.stdout.startsWith("[") ? `{"threads":${run.stdout}}` : run.stdout) };
}
export const custom = (client, words) =>
  client.events.filter((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes(words));
export async function until(what, done) {
  for (let at = 0; at < 300; at++) {
    const value = await done();
    if (value) return value;
    await new Promise((next) => setTimeout(next, 100));
  }
  throw new Error(`check failed: ${what} did not happen`);
}

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.script([
    { match: "^hello", toolCalls: [call("tool_search", { query: "tell another session something", limit: 4 })] },
    { onTool: "tool_search", text: "found $RESULT" },
    { match: "^tell (\\S+) (.+)$", times: 9, toolCalls: [call("thread_send", { thread: "$1", message: "$2" })] },
    { match: "^be busy", toolCalls: [call("bash", { command: "sleep 3" })] },
    { match: "THREAD_MESSAGE.*REPLY-PLEASE", times: 1, toolCalls: [call("thread_send", { thread: "alpha", message: "CIRCLE" })] },
    { onTool: "^thread_", text: "result $RESULT" },
    { onTool: "bash", text: "no longer busy" },
    { match: "THREAD_MESSAGE.*(ONE|NOW|TWO|THREE|FOUR|FIVE)", text: "HEARD-$1" },
    { text: "ok" },
  ]);
  const alpha = await rpc(world, ["--name", "alpha"]);
  let beta = await rpc(world, ["--name", "beta"]);
  try {
    await alpha.send("prompt", { message: "hello" });
    await beta.send("prompt", { message: "hello" });
    const listed = await until("both sessions listed with their names", () => {
      const { threads } = threadCommand(world, "list");
      return threads.length === 2 && threads.every(({ state, name }) => state === "idle" && ["alpha", "beta"].includes(name)) && threads;
    });
    const requests = world.modelLog().filter(({ kind }) => kind === "request");
    check(!requests[0].tools.some((name) => name.startsWith("thread_")) && requests[0].tools.includes("tool_search"), `nothing is loaded before it is needed: ${requests[0].tools}`);
    check(JSON.stringify(alpha.events).includes("thread_send"), "the search finds the tool");
    const betaId = listed.find(({ name }) => name === "beta").thread_id;

    await alpha.send("prompt", { message: "tell beta ONE" });
    await until("beta answers", () => JSON.stringify(beta.events).includes("HEARD-ONE"));
    const [first] = custom(beta, "THREAD_MESSAGE");
    check(first.message.content.includes("source=agent actor=alpha"), `the header names the sender: ${first.message.content}`);
    const read = threadCommand(world, "read", "beta");
    check(read.items.some(({ role, content }) => role === "assistant" && content === "HEARD-ONE"), "the answer can be read");

    // Into a running turn, or behind it when asked to; and once.
    await beta.send("prompt", { message: "be busy" });
    await beta.wait((event) => event.type === "tool_execution_start");
    equal(threadCommand(world, "send", "beta", "TWO", "--mode", "follow_up").delivery.kind, "queued", "waits for the turn");
    equal(custom(beta, "TWO").length, 0, "not in the middle of it");
    const now = threadCommand(world, "send", "beta", "NOW");
    equal(now.delivery.kind, "steered", "enters the turn");
    const waited = threadCommand(world, "read", "beta", "--wait-ms", "20000");
    equal([waited.wait.outcome, waited.state], ["settled", "idle"], "a reader can wait for the end");
    const order = waited.items.map(({ content }) => /^HEARD-(NOW|TWO)$/.exec(content)?.[1]).filter(Boolean);
    equal(order, ["NOW", "TWO"], "the one for the turn came first");
    await until("both show", () => custom(beta, "NOW").length > 0 && custom(beta, "TWO").length > 0);
    equal([custom(beta, "NOW").length, custom(beta, "TWO").length], [1, 1], "each delivered once");
    equal(threadCommand(world, "read", "beta", "--delivery", now.delivery_id).delivery.state, "applied", "the sender can ask what became of it");
    const news = threadCommand(world, "read", "beta", "--cursor", waited.next_cursor);
    equal([news.items, news.truncated], [[], false], "nothing new after the last message");

    // The receiver may answer the one that wrote, as a message of its own.
    await alpha.send("prompt", { message: "tell beta REPLY-PLEASE" });
    await until("the answer comes back", () => custom(alpha, "CIRCLE").length === 1);
    check(custom(alpha, "CIRCLE")[0].message.content.includes("sender_session="), "it names who answered");
    await new Promise((done) => setTimeout(done, 1500));
    equal([custom(alpha, "CIRCLE").length, custom(beta, "REPLY-PLEASE").length], [1, 1], "once each");

    // A session that was killed gets its message at the next start.
    beta.child.kill("SIGKILL");
    await new Promise((done) => beta.child.once("close", done));
    const offline = threadCommand(world, "send", "beta", "THREE", "--idempotency-key", "k3");
    equal(offline.delivery.kind, "queued_offline", "kept for the next start");
    equal(threadCommand(world, "send", "beta", "THREE", "--idempotency-key", "k3").deduplicated, true, "the same key sends nothing new");
    beta = await rpc(world, ["--session", betaId]);
    await until("beta hears it after the restart", () => JSON.stringify(beta.events).includes("HEARD-THREE"));
    await new Promise((done) => setTimeout(done, 1500));
    equal(custom(beta, "THREE").length, 1, "once");
    equal(custom(beta, "ONE").length, 0, "old messages are not delivered again");

    // Open in two processes: the last one opened is the one its user looks at.
    const second = await rpc(world, ["--session", betaId]);
    try {
      await until("the second process holds the session", () => threadCommand(world, "send", "beta", "FOUR", "--idempotency-key", "k4").kind === "ok" && custom(second, "FOUR").length === 1);
      equal(custom(beta, "FOUR").length, 0, "the first one leaves it alone");
      await until("the second is idle", () => threadCommand(world, "list").threads.find(({ thread_id }) => thread_id === betaId)?.state === "idle");
    } finally {
      await second.close();
    }
    threadCommand(world, "send", betaId.slice(0, 23), "FIVE");
    await until("the first one takes over when the second is closed", () => custom(beta, "FIVE").length === 1);

    const missing = threadCommand(world, "send", "nobody", "x");
    equal([missing.status, missing.error.code], [1, "not_found"], "unknown session");
    equal(threadCommand(world, "send", "beta").status, 2, "wrong usage");
  } finally {
    await alpha.close();
    await beta.close();
  }
  equal(threadCommand(world, "list").threads, [], "closed sessions are gone from the list");
}
