import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

function put(root, name, description) {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nProcedure body.`,
  );
}
export default async function skillsThreePlaces(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "settings.json"),
    JSON.stringify({ defaultProjectTrust: "always" }),
  );
  const user = join(world.agentDir(), "skills");
  const project = join(world.work, ".numaru", "skills");
  put(user, "personal-procedure", "Unique user procedure description.");
  put(project, "project-procedure", "Unique project procedure description.");
  put(user, "same-name", "USER_DESCRIPTION_MUST_LOSE");
  put(project, "same-name", "PROJECT_DESCRIPTION_MUST_WIN");
  const invalid = join(user, "missing-name");
  mkdirSync(invalid, { recursive: true });
  writeFileSync(
    join(invalid, "SKILL.md"),
    "---\ndescription: INVALID_MISSING_NAME_DESCRIPTION\n---\nBody.",
  );
  const untrusted = await world.ask("List skills before workspace trust");
  check(untrusted.code === 0, untrusted.stderr);
  const untrustedPrompt =
    world
      .modelLog()
      .filter((entry) => entry.kind === "system")
      .at(-1)?.systemPrompt ?? "";
  check(
    !untrustedPrompt.includes("PROJECT_DESCRIPTION_MUST_WIN"),
    "untrusted project skill offered",
  );
  check(
    !untrustedPrompt.includes("Unique project procedure description."),
    "untrusted project procedure offered",
  );
  world.settings({ trustedWorkspaces: [world.work] });
  const run = await world.ask("List available skills");
  check(run.code === 0, run.stderr);
  const prompt =
    world
      .modelLog()
      .filter((entry) => entry.kind === "system")
      .at(-1)?.systemPrompt ?? "";
  for (const name of ["plan-work", "personal-procedure", "project-procedure"])
    check(prompt.includes(name), `missing ${name}`);
  check(
    prompt.includes("PROJECT_DESCRIPTION_MUST_WIN"),
    "project winner absent",
  );
  check(
    !prompt.includes("USER_DESCRIPTION_MUST_LOSE"),
    "user duplicate offered",
  );
  check(
    !prompt.includes("INVALID_MISSING_NAME_DESCRIPTION"),
    "invalid skill offered",
  );
  check(
    prompt.split("<name>same-name</name>").length === 2,
    "duplicate skill offered",
  );
}
