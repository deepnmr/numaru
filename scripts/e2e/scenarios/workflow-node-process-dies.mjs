// The process of a node's worker is killed: the node starts again by itself, and the run completes.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const call = (name, args) => ({ name, arguments: args });
const table = () =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));

export default async function scenario(world) {
  const definition = { key: "k", name: "Dies", nodes: [{ id: "a", category: "quick", prompt: "TASK: node a. STOP WHEN done" }] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [call("workflow", { action: "start", definition })] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    // Publish the shell PID atomically; the retry sees the marker and finishes.
    { model: "second", match: "TASK: node a", toolCalls: [call("bash", { command: "if [ -e started ]; then echo again; else echo $$ > starting && mv starting started && sleep 60; fi" })] },
    { model: "second", onTool: ".", text: "second life" },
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

  const marker = join(world.work, "started");
  const client = await rpc(world);
  try {
    await client.send("prompt", { message: "draw the graph" });
    await until((now) => now.nodes[0].state === "running", "the node at work");
    for (let i = 0; i < 40 && !existsSync(marker); i++) await wait(250);
    check(existsSync(marker), "the worker started its tool");
    // Require RPC → worker → this world's active tool in one process snapshot.
    const tool = Number(readFileSync(marker, "utf8"));
    const parents = new Map(table());
    const worker = parents.get(tool);
    check(worker > 1 && parents.get(worker) === client.child.pid, "the worker owns this node's tool");
    process.kill(worker, "SIGKILL");
    const run = await until((now) => now.status !== "running", "the end of the run");
    equal([run.status, run.nodes[0].state, run.nodes[0].output, run.nodes[0].infraRetries], ["completed", "completed", "second life", 1], "the node came back once and finished");
    check(run.diagnostics.some((item) => item.message.startsWith("retried after infra failure (1/2)")), JSON.stringify(run.diagnostics));
  } finally {
    await client.close();
  }
}
