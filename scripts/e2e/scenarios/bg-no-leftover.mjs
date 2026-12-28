import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, signalPipe } from "../lib.mjs";
import { live } from "./bg-completion-wakes.mjs";

export default async function cleanup(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: { rules: [{ tool: "bash", match: "*", action: "allow" }] },
    }),
  );
  const pidFile = join(world.work, "child.pid");
  const readPid = signalPipe(pidFile);
  world.script([
    {
      match: "start tree",
      times: 1,
      toolCalls: [
        {
          name: "bg_run",
          arguments: {
            command: `sleep 1000 & child=$!; echo $child > '${pidFile}'; trap 'kill "$child"; wait "$child"; exit' TERM; wait`,
          },
        },
      ],
    },
    { onTool: "bg_run", text: "Running." },
  ]);
  const run = await live(world);
  let pid;
  try {
    const ready = readPid(10000);
    run.send("start tree");
    await run.until((events) =>
      events.some(
        (event) =>
          event.type === "message_end" &&
          JSON.stringify(event).includes("Running."),
      ),
    );
    const result = await ready;
    pid = Number(result.stdout);
    check(result.code === 0 && Number.isSafeInteger(pid) && pid > 0, "missing child pid");
  } finally {
    await run.close();
  }
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  check(!alive, "no background descendant survives shutdown");
}
