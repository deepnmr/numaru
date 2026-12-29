// A real model picks the category of a task by what the delegation guide says each one is for.
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

const jobs = [
  { want: "deep", text: "In src/lock.ts a lock is sometimes taken by two processes at once when they race. Find out why and fix it." },
  { want: "quick", text: "Rename the variable tmp to total in src/sum.ts; nothing else changes." },
];

export default async function realCategoryChoice(world) {
  await liveWorld(world);
  const all = Object.fromEntries(["default", "quick", "deep", "plan", "review", "explore"].map((name) => [name, [childModel]]));
  world.settings({ models: { categories: all } });
  const chosen = [];
  for (const job of jobs) {
    const run = await askReal(
      world,
      `Delegate this with the task tool, exactly one call with background true, and choose the category that fits it best. Do not do the work yourself. Then name the category you chose.\n\nTask: ${job.text}`,
    );
    checkRequestedModel(run);
    const call = run.events.find((event) => event.type === "tool_execution_start" && event.toolName === "task");
    const category = call?.args?.tasks?.[0]?.category ?? "(none)";
    chosen.push(`${job.want}->${category}`);
  }
  console.log(`chosen: ${chosen.join(", ")}`);
  check(
    chosen.every((pair) => pair.split("->")[0] === pair.split("->")[1]),
    `categories: ${chosen.join(", ")}`,
  );
}
