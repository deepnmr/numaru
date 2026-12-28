import { check } from "../lib.mjs";

export default async function (world) {
  world.settings({ models: { categories: { custom: ["script/second"] } } });
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "routed child", category: "custom" }],
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const outcome = JSON.parse(run.answer)[0];
  check(outcome.text.startsWith("second"), run.answer);
  check(outcome.answered.id === "second", run.answer);
}
