import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { live } from "./bg-completion-wakes.mjs";

export default async function monitors(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [{ tool: "bash", match: "*", action: "allow" }],
      },
    }),
  );
  const target = join(world.work, "ready");
  world.script([
    {
      match: "start watches",
      times: 1,
      toolCalls: [
        {
          name: "monitor",
          arguments: {
            op: "command",
            command: "printf 'one\\nMATCH-LINE\\nthree\\n'; cat",
            pattern: "^MATCH-LINE$",
            title: "lines",
          },
        },
        {
          name: "monitor",
          arguments: { op: "file", path: target, title: "file" },
        },
      ],
    },
    { onTool: "monitor", text: "Watching." },
    { text: "Wake received." },
  ]);
  const run = await live(world);
  try {
    run.send("start watches");
    await run.until(() =>
      world
        .modelLog()
        .some(
          (entry) =>
            entry.kind === "request" && /MATCH-LINE/.test(entry.lastText),
        ),
    );
    writeFileSync(target, "ready");
    await run.until(() =>
      world
        .modelLog()
        .some(
          (entry) =>
            entry.kind === "request" &&
            /ready/.test(entry.lastText) &&
            !/start watches/.test(entry.lastText),
        ),
    );
    const entries = world
      .sessionFiles()
      .flatMap((file) =>
        readFileSync(file, "utf8").trim().split("\n").map(JSON.parse),
      );
    const custom = entries.filter((entry) => entry.type === "custom_message");
    equal(
      custom.filter((entry) => /MATCH-LINE/.test(JSON.stringify(entry))).length,
      1,
      "one matching line wake",
    );
    check(
      custom.some((entry) => JSON.stringify(entry).includes(target)),
      "file creation wakes",
    );
  } finally {
    await run.close();
  }
}
