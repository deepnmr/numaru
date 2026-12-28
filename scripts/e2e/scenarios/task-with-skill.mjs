import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, repoRoot } from "../lib.mjs";

export default async function (world) {
  world.settings({ trustedWorkspaces: [world.work] });
  // Observe the actual spawn boundary; all services, including skills, are real.
  const layer = join(world.root, "observed-layer");
  mkdirSync(layer);
  writeFileSync(
    join(layer, "layer.json"),
    JSON.stringify({
      name: "numaru",
      version: "0.1.0",
      level: 1,
      engine: "^1.3.0",
      main: "index.mjs",
      product: { command: "nmr", displayName: "numaru", configDir: ".numaru" },
    }),
  );
  writeFileSync(
    join(layer, "index.mjs"),
    `import setup from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/index.ts")).href)};
export default function(api){api.layer.dir=${JSON.stringify(repoRoot)};const spawn=api.children.spawn.bind(api.children);api.children.spawn=(options)=>{api.emit("observed_instructions",{instructions:options.instructions});return spawn(options);};setup(api);}`,
  );
  await world.link(layer);
  for (const [name, body] of [
    ["requested", "REQUESTED SKILL TEXT"],
    ["unused", "UNUSED SKILL TEXT"],
  ]) {
    const dir = join(world.work, ".numaru", "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: Test skill ${name}.\n---\n${body}\n`,
    );
  }
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "skill child", skills: ["requested"] }],
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const instructions =
    run.events.find((event) => event.name === "observed_instructions")?.data
      .instructions ?? "";
  check(
    instructions.includes("REQUESTED SKILL TEXT"),
    "No requested skill body at child spawn boundary",
  );
  check(
    !instructions.includes("UNUSED SKILL TEXT"),
    "unrequested body included",
  );
  check(
    world
      .modelLog()
      .some(
        (entry) => entry.kind === "request" && entry.lastText === "skill child",
      ),
    "real child did not run",
  );
}
