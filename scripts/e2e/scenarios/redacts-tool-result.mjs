import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function redactsToolResult(world) {
  const values = [
    [
      "-----BEGIN " + "PRIVATE KEY-----",
      "sample",
      "-----END " + "PRIVATE KEY-----",
    ].join("\n"),
    "AKIA" + "A".repeat(16),
    "ghp_" + "B".repeat(36),
    "sk-" + "C".repeat(28),
    "xoxb-" + "D".repeat(19),
    "Bearer " + "E".repeat(29),
  ];
  const path = "sample.txt";
  writeFileSync(join(world.work, path), ["visible", ...values].join("\n"));
  world.script([{ toolCalls: [{ name: "read", arguments: { path } }] }]);
  const run = await world.ask("inspect fixture");
  equal(run.code, 0, "read exit");
  const result = world
    .modelLog()
    .flatMap((r) => r.toolResults ?? [])
    .find((r) => r.toolName === "read");
  check(
    result && !result.isError && result.text.includes("visible"),
    "model received the file",
  );
  for (const value of values)
    check(!result.text.includes(value), "no unmasked value");
  check(!result.text.includes("sample"), "no private key body");
  equal(result.text.match(/\[masked:/g)?.length, 6, "six markers");
  equal(
    result.text.split("\n").at(-1),
    "[numaru: masked 6 secret-shaped value(s)]",
    "final count line",
  );
}
