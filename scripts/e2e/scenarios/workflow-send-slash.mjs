// A message to a graph node that begins with a slash is text for the node, not a command of its session.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const call = (name, args) => ({ name, arguments: args });

export default async function scenario(world) {
  const definition = { key: "k", name: "Slash", nodes: [{ id: "one", category: "quick", prompt: "TASK: node one. STOP WHEN done" }] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [call("workflow", { action: "start", definition })] },
    { model: "main", match: "speak to one in (\\S+)", times: 1, toolCalls: [call("workflow", { action: "send", run_id: "$1", node_id: "one", message: "/debugging look at this" })] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    { model: "second", match: "TASK: node one", times: 1, toolCalls: [call("bash", { command: "sleep 4" })] },
    { model: "second", match: "/debugging look at this", text: "heard as text" },
    { model: "second", text: "heard something else" },
  ]);
  const root = join(world.home, ".numaru", "graph");
  const record = () => {
    const [session] = readdirSync(root);
    const [run] = readdirSync(join(root, session));
    return JSON.parse(readFileSync(join(root, session, run, "run.json"), "utf8"));
  };
  const until = async (test, what) => {
    for (let i = 0; i < 160; i++) {
      try {
        if (test(record())) return record();
      } catch {
        // Not written yet.
      }
      await wait(250);
    }
    throw new Error(`never: ${what}. ${JSON.stringify(record())}`);
  };

  const client = await rpc(world);
  try {
    await client.send("prompt", { message: "draw the graph" });
    const run = await until((now) => now.nodes[0].state === "running", "the node at work");
    await client.wait((event) => event.type === "agent_settled");
    await client.send("prompt", { message: `speak to one in ${run.id}`, streamingBehavior: "followUp" });
    const after = await until((now) => now.nodes[0].output?.includes("heard"), "the answer to the message");
    equal(after.nodes[0].output, "heard as text", "the node read the message as it was written");
    check(after.nodes[0].state === "completed", "the node completed again");
  } finally {
    await client.close();
  }
}
