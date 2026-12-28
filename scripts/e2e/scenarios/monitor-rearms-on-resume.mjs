import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { live } from "./bg-completion-wakes.mjs";

export default async function rearm(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: { rules: [{ tool: "bash", match: "*", action: "allow" }] },
    }),
  );
  const file = join(world.work, "watch.log");
  writeFileSync(file, "");
  world.script([
    {
      match: "start monitor",
      times: 1,
      toolCalls: [
        {
          name: "monitor",
          arguments: {
            op: "command",
            command: `tail -n +1 -F '${file}'`,
            pattern: "RESUMED-MATCH",
            title: "resume",
          },
        },
      ],
    },
    { onTool: "monitor", text: "Registered." },
  ]);
  const first = await world.ask("start monitor");
  check(first.code === 0, first.stderr);
  const id = first.events.find((event) => event.type === "session")?.id;
  check(id, "session id available");
  world.script([{ text: "Resumed." }]);
  const run = await live(world, id, ["--approve-monitor-restore=true"]);
  try {
    run.send("resume ready");
    await run.until((events) =>
      events.some((event) => event.type === "message_end"),
    );
    appendFileSync(file, "RESUMED-MATCH\n");
    await run.until(() =>
      world
        .modelLog()
        .some(
          (entry) =>
            entry.kind === "request" && /RESUMED-MATCH/.test(entry.lastText),
        ),
    );
  } finally {
    await run.close();
  }
}
