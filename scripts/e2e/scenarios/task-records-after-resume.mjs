import { check } from "../lib.mjs";

export default async function (world) {
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [
              { prompt: "recorded child", name: "saved", key: "correlation" },
            ],
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const first = await world.ask("parent");
  check(first.code === 0, first.stderr);
  world.script([
    {
      match: "^resume$",
      toolCalls: [{ name: "task_output", arguments: { name: "saved" } }],
    },
    { onTool: "^task_output$", text: "$RESULT" },
  ]);
  const run = await world.ask("resume", {
    args: ["--session", world.sessionFiles()[0]],
  });
  check(run.code === 0, run.stderr);
  const outcome = JSON.parse(run.answer);
  check(
    outcome.text === "main echo: recorded child" &&
      outcome.key === "correlation" &&
      outcome.state === "completed",
    run.answer,
  );
}
