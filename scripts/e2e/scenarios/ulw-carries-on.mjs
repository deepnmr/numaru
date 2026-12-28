// Ultrawork on the real engine: a plain word turns it on, a loop run and a plan go on without the user, then stop.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
export default async function scenario(world) {
  const plan = join(world.work, ".numaru", "plans", "ship.md");
  mkdirSync(join(world.work, ".numaru", "plans"), { recursive: true });
  writeFileSync(plan, "## TODOs\n- [ ] 1. Build\n");
  // Fact extraction would ask the same scripted model, and the turns are counted below.
  world.settings({ memory: { facts: { enabled: false } } });
  world.script([
    { match: "start the run", times: 1, toolCalls: [call("ulw_loop", { op: "create", brief: "- only goal" })] },
    { match: "numaru-ulw-loop>", times: 1, toolCalls: [call("ulw_loop", { op: "next" })] },
    { match: "numaru-ulw-loop>", times: 1, toolCalls: [call("ulw_loop", { op: "checkpoint", goalId: "G001-only-goal", status: "failed", evidence: "cannot" })] },
    { match: "take up the plan", times: 1, toolCalls: [call("ulw_work", { op: "start", plan: "ship" })] },
    { match: "numaru-ulw-execute>.*Next: 1", times: 1, toolCalls: [call("bash", { command: "sed -i.bak 's/\\[ \\]/[x]/' .numaru/plans/ship.md" })] },
    { match: "numaru-ulw-execute>.*final checks", times: 1, toolCalls: [call("ulw_work", { op: "complete" })] },
    { onTool: ".", text: "turn done" },
  ]);
  const client = await rpc(world);
  const quiet = async () => {
    // The run has stopped when nothing new starts for a while after a settled turn.
    for (let seen = -1; seen !== client.events.length; ) {
      seen = client.events.length;
      await new Promise((done) => setTimeout(done, 1500));
    }
  };
  try {
    await client.send("prompt", { message: "ulw start the run" });
    await quiet();
    const requests = () => world.modelLog().filter((row) => row.kind === "request");
    const contexts = () => world.modelLog().filter((row) => row.kind === "context_with_system").map((row) => JSON.stringify(row.event));
    check(contexts()[0].includes("<ultrawork-mode>") && contexts()[0].includes("# Ultrawork"), "the word brought the rules in before the first answer");
    const dir = join(world.work, ".numaru", "ulw-loop");
    const [session] = (await import("node:fs")).readdirSync(dir);
    const kinds = readFileSync(join(dir, session, "ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).kind);
    equal(kinds, ["plan_created", "goal_started", "goal_failed"], "the run went on by itself until nothing was left to do");
    const turns = requests().filter((row) => row.toolResults.length === 0).length;
    equal(turns, 3, "one prompt and two turns of its own, then silence");

    await client.send("prompt", { message: "take up the plan" });
    await quiet();
    check(readFileSync(plan, "utf8").includes("- [x] 1."), "the plan was worked off");
    const works = JSON.parse(readFileSync(join(world.work, ".numaru", "ulw-execute", "works.json"), "utf8"));
    equal(works.works.map((work) => work.status), ["completed"], "and closed");
    equal(requests().filter((row) => row.toolResults.length === 0).length, turns + 3, "again without another prompt");
  } finally {
    await client.close();
  }
}
