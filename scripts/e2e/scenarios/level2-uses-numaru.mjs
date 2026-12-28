import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, repoRoot } from "../lib.mjs";
import { rpc } from "../layers/level2/rpc.mjs";

export default async function scenario(world) {
  world.script([
    { toolCalls: [{ name: "upper_probe", arguments: {} }], times: 1 },
  ]);
  const client = await rpc(world, [
    "--layer",
    join(repoRoot, "scripts/e2e/layers/level2"),
    "--trust-layer",
  ]);
  try {
    await client.turn("probe upper API");
    const execution = client.events.find(
      (event) =>
        event.type === "tool_execution_end" && event.toolName === "upper_probe",
    );
    check(
      execution && !execution.isError,
      `upper probe succeeds: ${JSON.stringify(execution)}`,
    );
    const report = execution.result.details;
    equal(
      report.apiVersion,
      JSON.parse(readFileSync(join(repoRoot, "layer.json"), "utf8")).version,
      "public API version equals layer version",
    );
    for (const name of [
      "delegate",
      "todo",
      "goal",
      "memory",
      "sessions",
      "sessionModel",
    ])
      if (report.provided.includes(name))
        check(Object.hasOwn(report, name), `${name} answered`);
    equal(report.sessionModel.rejected, true, "unknown model rejected");
    if (report.delegate)
      check(
        report.delegate.every((outcome) => outcome.state === "completed"),
        "delegated tiny task completes",
      );
    if (report.memory)
      check(report.memory.length > 0, "memory search finds saved probe");
    equal(
      report.sessionModel.before,
      report.sessionModel.after,
      "unknown model leaves current unchanged",
    );
    console.log(
      `upper probe skipped unavailable services: ${report.skipped.join(", ") || "none"}`,
    );
  } finally {
    await client.close();
  }
}
