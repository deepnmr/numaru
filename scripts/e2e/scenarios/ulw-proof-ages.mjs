// On the real engine: the last step of a loop run names proof that is older than the last change of the project, and a
// plan that was taken up with one check at the end goes on that way without another prompt.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
export default async function scenario(world) {
  mkdirSync(join(world.work, ".numaru", "plans"), { recursive: true });
  writeFileSync(join(world.work, ".numaru", "plans", "ship.md"), "## TODOs\n- [ ] 1. Build\n");
  writeFileSync(join(world.work, "app.txt"), "one\n");
  const git = (...args) => execFileSync("git", args, { cwd: world.work, encoding: "utf8" });
  git("init", "-q");
  git("add", "app.txt");
  world.settings({ memory: { facts: { enabled: false } }, ulw: { continue: true } });
  const goalId = "G001-only-goal";
  const goals = [{ title: "only goal", objective: "x", successCriteria: [{ scenario: "cat app.txt", expectedEvidence: "one" }] }];
  world.script([
    { match: "start the run", times: 1, toolCalls: [call("ulw_loop", { op: "create", brief: "b", goals })] },
    { match: "numaru-ulw-loop>", times: 1, toolCalls: [call("ulw_loop", { op: "next" })] },
    { match: "prove it", times: 1, toolCalls: [call("ulw_loop", { op: "evidence", goalId, criterionId: "C001", status: "pass", evidence: "one" })] },
    { match: "ask for the form", times: 1, toolCalls: [call("ulw_loop", { op: "gate_template" })] },
    { match: "change it", times: 1, toolCalls: [call("bash", { command: "echo two > app.txt" })] },
    { match: "form again", times: 1, toolCalls: [call("ulw_loop", { op: "gate_template" })] },
    { match: "take up the plan", times: 1, toolCalls: [call("ulw_work", { op: "start", plan: "ship", light: true })] },
    { onTool: ".", text: "turn done" },
    { text: "nothing to do" },
  ]);
  const client = await rpc(world);
  const quiet = async () => {
    for (let seen = -1; seen !== client.events.length; ) {
      seen = client.events.length;
      await new Promise((done) => setTimeout(done, 1500));
    }
  };
  const say = async (message) => {
    await client.send("prompt", { message });
    await quiet();
  };
  try {
    await say("start the run");
    await say("prove it");
    const [session] = readdirSync(join(world.work, ".numaru", "ulw-loop"));
    const plan = () => JSON.parse(readFileSync(join(world.work, ".numaru", "ulw-loop", session, "goals.json"), "utf8"));
    check(/^[0-9a-f]{40}/.test(plan().goals[0].criteria[0].tree ?? ""), `the proof knows the state it was taken from: ${JSON.stringify(plan().goals[0].criteria[0])}`);
    const forms = () => client.events.filter((event) => event.type === "tool_execution_end" && JSON.stringify(event.result).includes("attemptDir") && JSON.stringify(event.result).includes("Replace every"));
    await say("ask for the form");
    check(!JSON.stringify(forms().at(-1).result).includes("has changed since"), "nothing changed, nothing is said");
    await say("change it");
    await say("form again");
    equal(forms().length, 2, "the form came twice");
    check(JSON.stringify(forms().at(-1).result).includes(`has changed since this was proven: ${goalId}/C001`), "the old proof is named");
    equal(git("diff", "--cached", "--name-only").trim(), "app.txt", "the index of the user is untouched");

    await say("take up the plan");
    const contexts = world.modelLog().filter((row) => row.kind === "context_with_system").map((row) => JSON.stringify(row.event));
    check(contexts.some((text) => text.includes("check once for the whole plan")), "the turn that numaru started keeps the one check at the end");
  } finally {
    await client.close();
  }
}
