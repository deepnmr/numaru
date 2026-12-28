import { check, equal } from "../lib.mjs";

export default async function (world) {
  world.settings({ delegate: { maxConcurrent: 2 } });
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: Array.from({ length: 6 }, (_, index) => ({
              prompt: `child-${index}`,
            })),
          },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const outcomes = JSON.parse(run.answer);
  equal(
    outcomes.map((outcome) => outcome.text),
    Array.from({ length: 6 }, (_, index) => `main echo: child-${index}`),
    "request order",
  );
  const running = run.events
    .filter((event) => event.name === "delegate_running")
    .map((event) => event.data.running);
  check(
    running.length === 12 &&
      Math.max(...running) <= 2 &&
      Math.max(...running) === 2,
    `running counts ${running}`,
  );
}
