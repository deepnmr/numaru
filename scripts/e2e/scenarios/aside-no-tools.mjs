import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, repoRoot } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
export default async function scenario(world) {
  world.script([
    {
      match: "Side question:",
      toolCalls: [
        {
          name: "write",
          arguments: { path: "forbidden-aside-file", content: "bad" },
        },
      ],
      times: 1,
    },
    { onTool: "write", text: "aside tool unavailable" },
  ]);
  world.settings({ disabled: ["aside"] });
  const layer = join(world.root, "aside-test-layer");
  const argvFile = join(world.root, "aside-argv.json");
  mkdirSync(layer);
  writeFileSync(
    join(layer, "layer.json"),
    JSON.stringify({
      name: "aside-test",
      version: "0.1.0",
      level: 2,
      engine: "^1.3.0",
      main: "index.mjs",
    }),
  );
  writeFileSync(
    join(layer, "index.mjs"),
    `import { writeFileSync } from 'node:fs';\nimport { createAside, asideInvocation, runAside } from ${JSON.stringify(pathToFileURL(join(repoRoot, "src/aside/index.ts")).href)};\nexport default api => { createAside(async request => { writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(asideInvocation().args)); return runAside(request); }).setup(api, { settings: () => ({ contextChars: 20000, timeoutMs: 120000 }) }); };\n`,
  );
  const client = await rpc(world, ["--layer", layer]);
  try {
    const from = client.events.length;
    await client.send("prompt", {
      message: "/aside create forbidden-aside-file",
    });
    await client.wait(
      (event) =>
        JSON.stringify(event).includes("aside tool unavailable") ||
        JSON.stringify(event).includes("Aside failed"),
      from,
    );
    check(
      !existsSync(join(world.work, "forbidden-aside-file")),
      "tool-less side cannot write",
    );
    check(
      JSON.parse(readFileSync(argvFile, "utf8")).includes("--no-tools"),
      "spawn argv includes --no-tools through test construction hook",
    );
    const side = world
      .modelLog()
      .find(
        (row) =>
          row.kind === "request" && row.lastText.includes("Side question:"),
      );
    check(side && side.tools.length === 0, "side has no tools");
  } finally {
    await client.close();
  }
}
