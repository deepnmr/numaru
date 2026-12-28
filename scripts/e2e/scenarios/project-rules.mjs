import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function projectRules(world) {
  const folder = join(world.work, ".numaru", "rules");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "b.md"),
    "SECOND_RULE_MARKER\n" + "rule text ".repeat(1000),
  );
  writeFileSync(join(folder, "a.md"), "FIRST_RULE_MARKER");
  writeFileSync(join(folder, "c.md"), "LAST_RULE_MARKER");
  const untrusted = await world.ask("check untrusted project rules");
  check(untrusted.code === 0, untrusted.stderr);
  check(
    !world
      .modelLog()
      .filter((entry) => entry.kind === "system")
      .at(-1)
      ?.systemPrompt.includes("FIRST_RULE_MARKER"),
    "untrusted project rules offered",
  );
  world.settings({ trustedWorkspaces: [world.work] });
  const run = await world.ask("follow project rules");
  check(run.code === 0, run.stderr);
  const prompt =
    world
      .modelLog()
      .filter((entry) => entry.kind === "system")
      .at(-1)?.systemPrompt ?? "";
  // Only the rules section: other features add their own sections after it.
  const rules = (prompt.split("## Project rules\n")[1] ?? "")
    .split("\n## ")[0]
    .trimEnd();
  check(rules.includes("### a.md\nFIRST_RULE_MARKER"), "first rule absent");
  check(
    rules.indexOf("FIRST_RULE_MARKER") < rules.indexOf("SECOND_RULE_MARKER"),
    "wrong rule ordering",
  );
  check(rules.length <= 8000, "rules exceed cap");
  check(rules.includes("Cut or left out: b.md, c.md"), "cut filenames missing");
  check(!rules.includes("LAST_RULE_MARKER"), "later file not omitted");
}
