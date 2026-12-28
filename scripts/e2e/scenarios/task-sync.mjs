import { check } from "../lib.mjs";

export default async function (world) {
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        { name: "task", arguments: { tasks: [{ prompt: "child" }] } },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  check(run.answer.includes("main echo: child"), run.answer);
  check(
    run.answer.includes('"answered":{"provider":"script","id":"main"}'),
    run.answer,
  );
}
