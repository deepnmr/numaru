import { check } from "../lib.mjs";

export default async function promptHasNumaru(world) {
  const run = await world.ask("hello");
  check(run.code === 0, run.stderr);
  const prompt =
    world
      .modelLog()
      .filter((entry) => entry.kind === "system")
      .at(-1)?.systemPrompt ?? "";
  check(prompt.includes("## Working with numaru"), "base section missing");
  check(prompt.includes("command is nmr"), "command missing");
  const extra = prompt.split("# numaru\n\n").at(-1);
  check(
    extra !== prompt && extra.length <= 6000,
    "numaru prompt exceeds empty-session budget",
  );
}
