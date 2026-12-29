// A refused answer is not carried on, on the real engine: neither by the goal, nor by the todo list, nor by a plan.
// Any other provider error leaves the goal as it was: it tries again.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
export default async function scenario(world) {
  mkdirSync(join(world.work, ".numaru", "plans"), { recursive: true });
  writeFileSync(join(world.work, ".numaru", "plans", "ship.md"), "## TODOs\n- [ ] 1. Build\n");
  // Fact extraction would ask the same scripted model, and the turns are counted below.
  world.settings({ memory: { facts: { enabled: false } } });
  const refusal = { message: "The model refused to complete the request" };
  world.script([
    { match: "make a list", times: 1, toolCalls: [call("todo", { op: "init", phases: [{ phase: "x", items: ["build it"] }] })] },
    { match: "set the goal", times: 1, toolCalls: [call("goal_set", { objective: "ship it" })] },
    { match: "take up the plan", times: 1, toolCalls: [call("ulw_work", { op: "start", plan: "ship" })] },
    { onTool: ".", error: refusal },
    { match: "something else", times: 1, error: { message: "strange answer from the provider" } },
    { match: ".", text: "went on" },
  ]);
  const client = await rpc(world);
  const turns = () => world.modelLog().filter((row) => row.kind === "request" && row.toolResults.length === 0).length;
  const after = async (message) => {
    const before = turns();
    await client.send("prompt", { message });
    for (let seen = -1; seen !== client.events.length; ) {
      seen = client.events.length;
      await new Promise((done) => setTimeout(done, 1500));
    }
    return turns() - before;
  };
  try {
    equal(await after("make a list"), 1, "the todo list does not go on after a refusal");
    equal(await after("set the goal"), 1, "nor does the goal");
    equal(await after("take up the plan"), 1, "nor does the plan");
    check((await after("something else")) > 1, "after another error the goal goes on as before");
  } finally {
    await client.close();
  }
}
