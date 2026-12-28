import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPreset } from "../../../src/guard/preset.ts";
import { check, equal, repoRoot } from "../lib.mjs";

export default async function failClosed(world) {
  installPreset({ agentDir: world.agentDir() });
  const dir = join(world.root, "broken");
  for (const file of ["layer.json", "package.json", "src"])
    cpSync(join(repoRoot, file), join(dir, file), { recursive: true });
  writeFileSync(
    join(dir, "src", "index.ts"),
    'throw new Error("guard fixture failure");\n',
  );
  const calls = [{ name: "bash", arguments: { command: "echo working" } }];
  world.script([{ toolCalls: calls }]);
  await world.link(dir);
  const broken = await world.ask("try tool");
  const status = broken.events.find((e) => e.type === "layer_status");
  check(
    JSON.stringify(status ?? {}).includes("guard fixture failure"),
    "layer problem: " + JSON.stringify(status)?.slice(0, 800),
  );
  const result = world
    .modelLog()
    .flatMap((r) => r.toolResults ?? [])
    .at(-1);
  check(
    result?.isError && /numaru/.test(result.text),
    "refused call: " + JSON.stringify(result),
  );
  await world.link();
  const healthy = await world.ask("try tool");
  equal(healthy.code, 0, "healthy run");
  const retry = world
    .modelLog()
    .flatMap((r) => r.toolResults ?? [])
    .at(-1);
  equal(retry.text.trim(), "working", "same command works");
}
