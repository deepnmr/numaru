import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc, planRules, readPlan, ledger } from "./plan-work-verify.mjs";
export default async function scenario(world) {
  world.script(planRules("REJECT: verification needs work"));
  const client = await rpc(world);
  try {
    await client.send("prompt", { message: "/plan example" });
    await client.wait((event) =>
      JSON.stringify(event).includes("Rejected plan:"),
    );
    check(readPlan(world).includes("status: rejected"), "rejected status");
    check(
      readFileSync(
        join(world.work, ".numaru/plans/example.research.md"),
        "utf8",
      ).includes("research fact marker"),
      "research file",
    );
    equal(
      ledger(world).map((line) => line.criterion),
      ["research", "plan", "review"],
      "three recorded stages",
    );
    const requests = world.modelLog().filter((row) => row.kind === "request");
    const review = requests.filter((row) =>
      row.lastText.startsWith("Judge the plan"),
    );
    equal(review.length, 1, "single review");
    check(
      !review[0].lastText.includes("research fact marker"),
      "review gets only plan path",
    );
    const from = client.events.length;
    await client.send("prompt", { message: "/work example" });
    check(
      !client.events.slice(from).some((event) => event.type === "agent_start"),
      "rejected plan does not start execution",
    );
    check(
      JSON.stringify(client.events.slice(from)).includes("rejected"),
      "rejection explained",
    );
  } finally {
    await client.close();
  }
}
