// A graph from the user's folder on the real engine: listed, checked, started twice under one ending, then as a new run.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } }, models: { categories: { quick: ["script/second"] } } });
  const folder = join(world.home, ".numaru", "dags");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const node = { id: "only", category: "quick", prompt: "TASK: write about {{key}}. STOP WHEN done" };
  writeFileSync(join(folder, "nightly.json"), JSON.stringify({ key: "nightly", name: "Nightly", nodes: [node] }));
  const step = (match, args) => ({ model: "main", match, times: 1, toolCalls: [{ name: "workflow", arguments: args }] });
  world.script([
    step("^look", { action: "library" }),
    step("^check", { action: "load", saved: "nightly", suffix: "a" }),
    step("^first", { action: "start", saved: "nightly", suffix: "a" }),
    step("^again", { action: "start", saved: "nightly", suffix: "a" }),
    step("^fresh", { action: "start", saved: "nightly" }),
    { model: "main", onTool: ".", text: "$RESULT" },
    { model: "main", text: "heard" },
    { model: "second", match: "TASK: write about", text: "WRITTEN" },
  ]);
  const root = join(world.home, ".numaru", "graph");
  const runs = () => {
    try {
      return readdirSync(root).flatMap((session) => readdirSync(join(root, session)).map((run) => JSON.parse(readFileSync(join(root, session, run, "run.json"), "utf8"))));
    } catch {
      return [];
    }
  };
  const until = async (test, what) => {
    for (let i = 0; i < 120 && !test(); i++) await new Promise((done) => setTimeout(done, 250));
    check(test(), `${what}: ${JSON.stringify(runs().map((run) => [run.key, run.status]))}`);
  };
  const client = await rpc(world);
  const results = [];
  try {
    const say = async (message) => {
      const answered = client.wait((event) => event.type === "tool_execution_end" && event.toolName === "workflow" && !results.includes(event));
      await client.send("prompt", { message, streamingBehavior: "followUp" });
      const event = await answered;
      results.push(event);
      await new Promise((done) => setTimeout(done, 1000));
      return JSON.stringify(event.result);
    };
    check((await say("look")).includes("nightly: Nightly, 1 nodes"), "the list names it");
    check((await say("check")).includes("Nothing was started"), "the check only looks");
    equal(runs().length, 0, "no run so far");
    await say("first");
    await until(() => runs().some((run) => run.key === "nightly-a" && run.status === "completed"), "the first run");
    equal(runs()[0].nodes[0].output, "WRITTEN", "the helper answered");
    check(runs()[0].nodes[0].effectivePrompt.includes("about nightly-a."), "the mark was filled in");
    check((await say("again")).includes("already has a run"), "the same ending finds the run that exists");
    equal(runs().length, 1, "and starts none");
    await say("fresh");
    await until(() => runs().filter((run) => run.status === "completed").length === 2, "a second run");
    check(runs().some((run) => /^nightly-\d{8}-\d{6}$/.test(run.key)), "with the time as its ending");
  } finally {
    await client.close();
  }
}
