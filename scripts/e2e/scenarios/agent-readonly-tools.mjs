import { check } from "../lib.mjs";

export default async function (world) {
  world.script([
    {
      match: "^readonly child$",
      toolCalls: [{ name: "bash", arguments: { command: "printf forbidden" } }],
    },
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "readonly child", agent: "explore" }],
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const child = world
    .modelLog()
    .find(
      (record) =>
        record.kind === "request" && record.lastText === "readonly child",
    );
  check(child !== undefined, "child request missing");
  check(run.answer.includes("read-only"), run.answer);
  check(child.tools.includes("read"), "read missing");
}
