// A node of a failed run that somebody spoke to again: it goes on after a restart, can be stopped, and stays out of
// reach of other sessions.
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
  const node = (id, more = {}) => ({ id, category: "quick", prompt: `TASK: node ${id}. STOP WHEN done`, ...more });
  const definition = { key: "k", name: "Revived", nodes: [node("bad"), node("end", { dependsOn: ["bad"] })] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [call("workflow", { action: "start", definition })] },
    { model: "main", match: "speak to bad in (\\S+)", times: 2, toolCalls: [call("workflow", { action: "send", run_id: "$1", node_id: "bad", message: "try it slowly" })] },
    { model: "main", match: "stop (\\S+)", times: 1, toolCalls: [call("workflow", { action: "cancel", run_id: "$1" })] },
    { model: "main", match: "look at (\\S+)", times: 1, toolCalls: [call("task_output", { id: "$1" })] },
    { model: "main", onTool: "^task_output$", text: "$RESULT" },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    { model: "second", match: "TASK: node bad", error: { message: "bad request", status: 400 } },
    { model: "second", match: "try it slowly", toolCalls: [call("bash", { command: "sleep 60" })] },
    { model: "second", match: "was stopped before your last turn", error: { message: "still bad", status: 400 } },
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
  const bad = (run) => run.nodes[0];

  const before = children(process.pid);
  let client = await rpc(world);
  let run;
  try {
    await client.send("prompt", { message: "draw the graph" });
    run = await until((now) => now.status === "failed", "the failure of the run");
    await client.wait((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes("First failure at bad"));
    await client.wait((event) => event.type === "agent_settled");
    await client.send("prompt", { message: `speak to bad in ${run.id}`, streamingBehavior: "followUp" });
    await until((now) => bad(now).state === "running", "the node at work again");
  } finally {
    await client.close();
  }
  equal([record().status, bad(record()).state], ["failed", "running"], "closed while the node was at work");

  client = await rpc(world, ["--continue"]);
  try {
    run = await until((now) => bad(now).error?.message.includes("still bad"), "the end of the node after the restart");
    equal([run.status, bad(run).state], ["failed", "failed"], "its worker was taken up again and its end was written down");
    await client.wait((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes("after your message"));
    await client.wait((event) => event.type === "agent_settled");
    await client.send("prompt", { message: `speak to bad in ${run.id}`, streamingBehavior: "followUp" });
    await until((now) => bad(now).state === "running", "the node at work once more");
    const main = children(process.pid).find((pid) => !before.includes(pid));
    const helpers = children(main);
    check(helpers.length > 0, "a helper is at work");
    await client.wait((event) => event.type === "agent_settled");
    await client.send("prompt", { message: `stop ${run.id}`, streamingBehavior: "followUp" });
    run = await until((now) => bad(now).state === "cancelled", "the stopped node");
    equal(run.status, "failed", "the run stays as it ended");
    for (let i = 0; i < 40 && children(main).some((pid) => helpers.includes(pid)); i++) await wait(250);
    check(!children(main).some((pid) => helpers.includes(pid)), "the process of the node ended");
  } finally {
    await client.close();
  }

  const other = await world.ask(`look at ${bad(run).workerId}`);
  check(other.answer.includes("Unknown task"), `another session does not see it: ${other.answer}`);
}
