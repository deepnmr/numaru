// Two sessions on the real engine that answer each other more often than the old limit of four hops allowed, and stop
// when neither has anything left to say: no limit ends the exchange, the sessions do.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call, custom, threadCommand, until } from "./thread-talks.mjs";

const rounds = 7;
export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  // alpha writes the odd rounds, beta the even ones; the last one is answered with words only.
  const answers = Array.from({ length: rounds - 1 }, (_, at) => ({
    match: `THREAD_MESSAGE[\\s\\S]*"ROUND-${at + 1}"`,
    times: 1,
    toolCalls: [call("thread_send", { thread: at % 2 === 0 ? "alpha" : "beta", message: `ROUND-${at + 2}` })],
  }));
  world.script([
    { match: "^hello", toolCalls: [call("tool_search", { query: "tell another session something", limit: 4 })] },
    { onTool: "tool_search", text: "found" },
    { match: "^start", times: 1, toolCalls: [call("thread_send", { thread: "beta", message: "ROUND-1" })] },
    ...answers,
    { onTool: "^thread_", text: "sent $RESULT" },
    { match: `THREAD_MESSAGE[\\s\\S]*"ROUND-${rounds}"`, text: "NOTHING-MORE-TO-SAY" },
    { text: "ok" },
  ]);
  const alpha = await rpc(world, ["--name", "alpha"]);
  const beta = await rpc(world, ["--name", "beta"]);
  try {
    for (const client of [alpha, beta]) {
      const from = client.events.length;
      await client.send("prompt", { message: "hello" });
      await client.wait((event) => event.type === "agent_settled", from);
    }
    await until("both sessions listed", () => threadCommand(world, "list").threads.length === 2);
    await alpha.send("prompt", { message: "start" });
    await until("the last round arrives and is answered in words", () => JSON.stringify(beta.events).includes("NOTHING-MORE-TO-SAY"));
    // Quiet for a while: nobody writes again.
    await new Promise((done) => setTimeout(done, 5000));
    const states = threadCommand(world, "list").threads.map(({ state }) => state);
    equal(states, ["idle", "idle"], "both sessions rest");
    const store = new DatabaseSync(join(world.home, ".numaru", "agent", "gateway", "gateway.sqlite"), { readOnly: true });
    const rows = store.prepare("SELECT body, hop, state, chain FROM messages ORDER BY created_at").all();
    store.close();
    equal(rows.map(({ body }) => body), Array.from({ length: rounds }, (_, at) => `ROUND-${at + 1}`), "every round once, and nothing after the last");
    equal(rows.map(({ hop }) => hop), Array.from({ length: rounds }, (_, at) => at + 1), "each answer one hop further");
    equal(new Set(rows.map(({ chain }) => chain)).size, 1, "one exchange");
    check(rows.every(({ state }) => state === "applied" || state === "admitted"), `all delivered: ${JSON.stringify(rows)}`);
    for (let round = 1; round <= rounds; round++) equal(custom(round % 2 === 1 ? beta : alpha, `\\"ROUND-${round}\\"`).length, 1, `round ${round} delivered once`);
    console.log(`messages back and forth: ${rows.length}`);
  } finally {
    await alpha.close();
    await beta.close();
  }
}
