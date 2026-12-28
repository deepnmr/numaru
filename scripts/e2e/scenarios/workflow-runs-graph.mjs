// The graph runner on the real engine: nodes are processes of their own, start in order, survive the end of the main
// process, can be spoken to after they failed, and leave nothing behind.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const children = (parent) =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === parent)
    .map(([pid]) => pid);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export default async function scenario(world) {
  const node = (id, more = {}) => ({ id, category: "quick", prompt: `TASK: node ${id}. STOP WHEN done`, ...more });
  const definition = { key: "k", name: "E2E", nodes: [node("first"), node("slow"), node("bad", { dependsOn: ["first"] }), node("end", { dependsOn: ["bad", "slow"] })] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [call("workflow", { action: "start", definition })] },
    { model: "main", match: "say again to bad in (\\S+)", times: 1, toolCalls: [call("workflow", { action: "send", run_id: "$1", node_id: "bad", message: "try it once more" })] },
    { model: "main", match: "go on with (\\S+)", times: 1, toolCalls: [call("workflow", { action: "retry", run_id: "$1", node_id: "end" })] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    { model: "second", match: "TASK: node first", text: "RESULT-FIRST" },
    { model: "second", match: "TASK: node slow", toolCalls: [call("bash", { command: "echo begun >> slow.txt; sleep 20; echo late >> slow.txt" })] },
    { model: "second", match: "was stopped before your last turn", text: "SLOW-WENT-ON" },
    { model: "second", match: "TASK: node bad", error: { message: "bad request", status: 400 } },
    { model: "second", match: "try it once more", text: "BAD-IS-GOOD-NOW" },
    { model: "second", match: "TASK: node end", text: "RESULT-END" },
    { model: "second", onTool: ".", text: "slow done" },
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
    throw new Error(`never: ${what}. ${JSON.stringify(record().nodes)} ${world.modelLog().filter((row) => row.kind === "request").length} requests`);
  };
  const states = (run) => Object.fromEntries(run.nodes.map((item) => [item.id, item.state]));

  const before = children(process.pid);
  let client = await rpc(world);
  let run;
  let helpers;
  try {
    await client.send("prompt", { message: "draw the graph" });
    run = await until((now) => states(now).bad === "failed" && states(now).slow === "running", "the failure of one node while another runs");
    equal(states(run), { first: "completed", slow: "running", bad: "failed", end: "pending" }, "order and failure");
    equal(run.nodes[0].output, "RESULT-FIRST", "the result of a node is kept");
    for (let i = 0; i < 40; i++) {
      if (existsText(world, "slow.txt").includes("begun")) break;
      await wait(250);
    }
    const main = children(process.pid).find((pid) => !before.includes(pid));
    helpers = children(main);
    check(helpers.length >= 1, "a node at work is a process of its own");
    const offered = world.modelLog().filter((row) => row.kind === "request" && row.model === "second").at(0).tools;
    check(offered.includes("bash") && !offered.includes("workflow") && !offered.includes("task") && !offered.includes("goal_set"), `a node leads nobody: ${offered}`);
  } finally {
    await client.close();
  }
  for (let i = 0; i < 40 && helpers.some(alive); i++) await wait(250);
  check(!helpers.some(alive), "no process outlives the session");
  equal(record().status, "paused", "the run is put to rest");

  client = await rpc(world, ["--continue"]);
  try {
    run = await until((now) => now.status === "failed", "the end of the resumed run");
    equal(states(run), { first: "completed", slow: "completed", bad: "failed", end: "skipped" }, "what was finished stays, what was cut off went on");
    equal(run.nodes[1].output, "SLOW-WENT-ON", "with its own conversation");
    equal(run.nodes[0].attempt, 1, "and nothing was done twice");
    await client.wait((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes("claim, not a proof"));
    await client.wait((event) => event.type === "agent_settled");
    await client.send("prompt", { message: `say again to bad in ${run.id}` });
    run = await until((now) => states(now).bad === "completed", "the node that was spoken to");
    equal(run.nodes[2].output, "BAD-IS-GOOD-NOW", "the failed node went on");
    await wait(1500);
    await client.send("prompt", { message: `go on with ${run.id}`, streamingBehavior: "followUp" });
    run = await until((now) => now.status === "completed", "the completion");
    equal(run.nodes[3].output, "RESULT-END", "the last node ran after the repair");
  } finally {
    await client.close();
  }
}
function existsText(world, name) {
  try {
    return readFileSync(join(world.work, name), "utf8");
  } catch {
    return "";
  }
}
