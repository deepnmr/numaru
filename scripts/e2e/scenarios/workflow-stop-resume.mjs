// The user stops a run at work, guides it and lets it go on: the node goes on in its saved session and reads the guidance.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const call = (name, args) => ({ name, arguments: args });
const table = () =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
const children = (parent) => table().filter(([, ppid]) => ppid === parent).map(([pid]) => pid);

export default async function scenario(world) {
  const definition = { key: "k", name: "Stops", nodes: [{ id: "a", category: "quick", prompt: "TASK: node a. STOP WHEN done" }] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [call("workflow", { action: "start", definition })] },
    { model: "main", match: "stop (\\S+)", times: 1, toolCalls: [call("workflow", { action: "stop", run_id: "$1" })] },
    { model: "main", match: "guide (\\S+)", times: 1, toolCalls: [call("workflow", { action: "guide", run_id: "$1", message: "Write GUIDED in your answer." })] },
    { model: "main", match: "resume (\\S+)", times: 1, toolCalls: [call("workflow", { action: "resume", run_id: "$1" })] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    { model: "second", match: "Write GUIDED", text: "GUIDED and done" },
    { model: "second", match: "TASK: node a", toolCalls: [call("bash", { command: "sleep 60" })] },
    { model: "second", text: "no guidance seen" },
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

  const before = children(process.pid);
  const client = await rpc(world);
  try {
    await client.send("prompt", { message: "draw the graph" });
    let run = await until((now) => now.nodes[0].state === "running", "the node at work");
    const main = children(process.pid).find((pid) => !before.includes(pid));
    let helpers = [];
    for (let i = 0; i < 40 && helpers.length === 0; i++) {
      helpers = children(main);
      await wait(250);
    }
    check(helpers.length > 0, "the worker has a process");
    await client.wait((event) => event.type === "agent_settled");
    const ask = async (text) => {
      const from = client.events.length;
      await client.send("prompt", { message: text, streamingBehavior: "followUp" });
      await client.wait((event) => event.type === "agent_settled", from);
    };
    await ask(`stop ${run.id}`);
    run = await until((now) => now.status === "paused", "the stop");
    check(run.stoppedByUser === true, "stopped by the user");
    for (let i = 0; i < 40 && children(main).some((pid) => helpers.includes(pid)); i++) await wait(250);
    check(!children(main).some((pid) => helpers.includes(pid)), "the process of the node ended");
    await ask(`guide ${run.id}`);
    await ask(`resume ${run.id}`);
    run = await until((now) => now.status !== "running" && now.status !== "paused", "the end of the run");
    equal([run.status, run.nodes[0].output, run.guidance?.[0]?.state], ["completed", "GUIDED and done", "delivered"], "the node went on with the guidance");
  } finally {
    await client.close();
  }
}
