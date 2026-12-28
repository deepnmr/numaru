import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { live } from "./bg-completion-wakes.mjs";

export default async function permissions(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [
          { tool: "bash", match: "rm *", action: "deny" },
          { tool: "bash", match: "echo *", action: "allow" },
        ],
      },
    }),
  );
  const scratch = join(world.work, "scratch");
  mkdirSync(scratch);
  for (const tool of ["bg_run", "bash"]) {
    for (const [command, denied] of [
      [`rm -rf ${scratch}`, true],
      ["echo ok", false],
    ]) {
      world.script([
        {
          match: "check command",
          times: 1,
          toolCalls: [{ name: tool, arguments: { command } }],
        },
        { onTool: tool, text: "$RESULT" },
      ]);
      const rpc = await live(world);
      let answer;
      try {
        rpc.send("check command");
        await rpc.until((events) =>
          events.some(
            (event) =>
              event.type === "message_end" &&
              event.message?.role === "assistant" &&
              event.message?.stopReason === "stop",
          ),
        );
        if (tool === "bg_run" && !denied)
          await rpc.until((events) =>
            events.some((event) =>
              JSON.stringify(event).includes("exit code 0"),
            ),
          );
        answer = rpc.events
          .filter(
            (event) =>
              event.type === "message_end" &&
              event.message?.role === "assistant",
          )
          .map((event) => JSON.stringify(event.message))
          .join("\n");
      } finally {
        await rpc.close();
      }
      check(existsSync(scratch), "denied deletion never runs");
      if (denied)
        check(
          /denied|deny|refus|permission/i.test(answer),
          `${tool} refuses: ${answer}`,
        );
      else
        check(
          tool === "bg_run" ? /Started/.test(answer) : /ok/.test(answer),
          `${tool} allows echo: ${answer}`,
        );
    }
  }
}
