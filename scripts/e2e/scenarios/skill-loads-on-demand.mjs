import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function skillLoadsOnDemand(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "settings.json"),
    JSON.stringify({ defaultProjectTrust: "always" }),
  );
  const folder = join(world.work, ".numaru", "skills", "on-demand");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "SKILL.md");
  writeFileSync(
    path,
    "---\nname: on-demand\ndescription: Load this procedure only when needed for this task.\n---\nBODY_ONLY_SEQUOIA_MARKER\nRead and apply the procedure.",
  );
  world.settings({ trustedWorkspaces: [world.work] });
  world.script([
    {
      match: "load procedure",
      toolCalls: [{ name: "read", arguments: { path } }],
    },
  ]);
  const run = await world.ask("load procedure");
  check(run.code === 0, run.stderr);
  const records = world.modelLog();
  const prompt =
    records.find((entry) => entry.kind === "system")?.systemPrompt ?? "";
  check(
    prompt.includes("on-demand") && prompt.includes("Load this procedure only"),
    "skill metadata absent",
  );
  check(
    !prompt.includes("BODY_ONLY_SEQUOIA_MARKER"),
    "body loaded before request",
  );
  const requests = records.filter((entry) => entry.kind === "request");
  check(
    !JSON.stringify(requests[0]).includes("BODY_ONLY_SEQUOIA_MARKER"),
    "first model request includes body",
  );
  check(
    requests
      .slice(1)
      .some((entry) =>
        JSON.stringify(entry).includes("BODY_ONLY_SEQUOIA_MARKER"),
      ),
    "body not visible after engine read",
  );
}
