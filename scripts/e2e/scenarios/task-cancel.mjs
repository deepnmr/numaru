import { check } from "../lib.mjs";

export default async function (world) {
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "cancel child", name: "cancelled" }],
            background: true,
          },
        },
      ],
    },
    {
      match: "^cancel child$",
      toolCalls: [
        { name: "bash", arguments: { command: "read value", timeout: 60 } },
      ],
    },
    {
      onTool: "^task$",
      toolCalls: [{ name: "task_cancel", arguments: { name: "cancelled" } }],
    },
    {
      onTool: "^task_cancel$",
      toolCalls: [{ name: "task_output", arguments: { name: "cancelled" } }],
    },
    { onTool: "^task_output$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  check(run.answer.includes('"state":"cancelled"'), run.answer);
  const cancel = run.events.find((event) => event.type === "message_end" && event.message?.toolName === "task_cancel");
  check(cancel?.message.durationMs < 2000, JSON.stringify(cancel));
  const deliveries = run.events.filter((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes("cancel child"));
  check(deliveries.length === 0, JSON.stringify(deliveries));
}
