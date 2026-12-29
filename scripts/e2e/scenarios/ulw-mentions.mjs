// Which messages bring the ultrawork rules in, on the real engine: ruling the word out does not, a /skill: command
// brings them itself so they never come twice, and a plan with a blocked row is closed as delivered in part. A workflow
// that is ordered becomes the mode of the turn, by plain words and by its command; one that is only named does not.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
export default async function scenario(world) {
  mkdirSync(join(world.work, ".numaru", "plans"), { recursive: true });
  writeFileSync(join(world.work, ".numaru", "plans", "ship.md"), "## TODOs\n- [x] 1. Build\n- [~] 2. Publish: no account\n");
  world.settings({ memory: { facts: { enabled: false } } });
  world.script([
    { match: "take up the plan", times: 1, toolCalls: [call("ulw_work", { op: "start", plan: "ship" })] },
    { match: "numaru-ulw-execute>.*final checks", times: 1, toolCalls: [call("ulw_work", { op: "complete" })] },
    { onTool: ".", text: "turn done" },
    { match: ".", text: "answered" },
  ]);
  const client = await rpc(world);
  const quiet = async () => {
    for (let seen = -1; seen !== client.events.length; ) {
      seen = client.events.length;
      await new Promise((done) => setTimeout(done, 1500));
    }
  };
  const shown = () => JSON.stringify(world.modelLog().findLast((row) => row.kind === "context_with_system").event);
  const times = (text, part) => text.split(part).length - 1;
  try {
    for (const message of ["avoid ulw for this", "[lead via coordinator -> lane, PR#1] ulw done", "run 'ulw' test file", "ulw 말고 그냥 답해"]) {
      await client.send("prompt", { message });
      await quiet();
    }
    equal(times(shown(), "<ultrawork-mode>"), 0, "none of the mentions brought the rules in");

    await client.send("prompt", { message: "/skill:ultrawork look at the project" });
    await quiet();
    check(shown().includes('<skill name=\\"ultrawork\\"'), "the engine put the skill into the message");
    equal(times(shown(), "<ultrawork-mode>"), 0, "and numaru did not add the rules once more");
    await client.send("prompt", { message: "ulw the tests too" });
    await quiet();
    equal(times(shown(), "<ultrawork-mode>"), 0, "a later request does not bring them again");
    equal(times(shown(), "<numaru-ultrawork-reminder>"), 1, "but the reminder");

    const mode = "<numaru-mass-ulw-mode>";
    await client.send("prompt", { message: "how does mass ulw work?" });
    await quiet();
    equal([times(shown(), mode), times(shown(), "The message names mass-ulw")], [0, 1], "a question only points to the workflow");
    await client.send("prompt", { message: "mass ulw로 돌려줘" });
    await quiet();
    equal(times(shown(), mode), 1, "an order settles it");
    await client.send("prompt", { message: "/mass-ulw look at the project" });
    await quiet();
    equal(times(shown(), mode), 2, "and so does its command");
    check(/skills\/mass-ulw\/references\/planning\.md/.test(shown()), "with the file to read first");
    await client.send("prompt", { message: "/ulw-research compare two parsers" });
    await quiet();
    check(shown().includes("<numaru-ulw-research-mode>") && /Read [^ ]*skills\/browser\/SKILL\.md together/.test(shown()), "research brings the browser skill along");

    await client.send("prompt", { message: "take up the plan" });
    await quiet();
    const { works } = JSON.parse(readFileSync(join(world.work, ".numaru", "ulw-execute", "works.json"), "utf8"));
    equal(works.map((work) => [work.status, work.unmet]), [["completed", ["2. Publish: no account"]]], "the plan was closed with its unmet row");
    check(shown().includes("Delivered in part: 1 row"), "and the model was told so");
  } finally {
    await client.close();
  }
}
