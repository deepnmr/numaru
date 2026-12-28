// The main process is killed while a graph is at work. Its helpers end by themselves, and the next start of the
// session goes on from the log.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const table = () =>
  execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
const children = (parent) => table().filter(([, ppid]) => ppid === parent).map(([pid]) => pid);

export default async function scenario(world) {
  const node = (id, more = {}) => ({ id, category: "quick", prompt: `TASK: node ${id}. STOP WHEN done`, ...more });
  const definition = { key: "k", name: "Killed", nodes: [node("done"), node("cut", { dependsOn: ["done"] })] };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "draw the graph", times: 1, toolCalls: [{ name: "workflow", arguments: { action: "start", definition } }] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "second", match: "TASK: node done", text: "ONE" },
    { model: "second", match: "TASK: node cut", toolCalls: [{ name: "bash", arguments: { command: "touch begun; sleep 30" } }] },
    { model: "second", match: "was stopped before your last turn", text: "TWO" },
  ]);
  const before = children(process.pid);
  let client = await rpc(world);
  await client.send("prompt", { message: "draw the graph" });
  await client.wait((event) => event.type === "agent_settled");
  for (let i = 0; i < 60 && !existsSync(join(world.work, "begun")); i++) await wait(250);
  const main = children(process.pid).find((pid) => !before.includes(pid));
  const helpers = children(main);
  check(helpers.length > 0, "a helper is at work");
  const closed = client.close();
  process.kill(main, "SIGKILL");
  await closed;
  for (let i = 0; i < 60 && table().some(([pid]) => helpers.includes(pid)); i++) await wait(250);
  check(!table().some(([pid]) => helpers.includes(pid)), "helpers of a killed process end by themselves");

  const root = join(world.home, ".numaru", "graph");
  const session = join(root, readdirSync(root)[0]);
  const record = () => JSON.parse(readFileSync(join(session, readdirSync(session)[0], "run.json"), "utf8"));
  equal(record().status, "running", "nobody could write that it was stopped");
  client = await rpc(world, ["--continue"]);
  try {
    for (let i = 0; i < 100 && record().status !== "completed"; i++) await wait(250);
    equal(record().nodes.map((item) => [item.state, item.output, item.attempt]), [["completed", "ONE", 1], ["completed", "TWO", 1]], "the run went on");
  } finally {
    await client.close();
  }
}
