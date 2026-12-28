import { check, equal } from "../lib.mjs";

export default async function (world) {
  world.settings({
    models: { categories: { custom: ["script/main", "script/second"] } },
  });
  world.script([
    {
      match: "^fallback child$",
      model: "main",
      error: { status: 503, message: "503 model unavailable" },
    },
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "fallback child", category: "custom" }],
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const outcome = JSON.parse(run.answer)[0];
  check(outcome.answered.id === "second" && outcome.fallback, run.answer);
  equal(
    outcome.attempts.map((attempt) => [attempt.model.id, attempt.reason]),
    [
      ["main", "server_error"],
      ["second", undefined],
    ],
    "fallback attempts",
  );
}
