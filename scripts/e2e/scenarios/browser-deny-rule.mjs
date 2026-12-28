import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { configure, steps, op, results } from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [{ tool: "browser", action: "deny" }],
      },
    }),
  );
  const run = await steps(world, [
    op("open", { url: "data:text/html,denied" }),
  ]);
  check(
    /denied|deny|permission/i.test(run.answer),
    "engine permission did not deny browser",
  );
  check(
    !run.events.some(
      (event) =>
        event.type === "layer_event" &&
        JSON.stringify(event).includes("browser_loaded"),
    ),
    "denied call loaded browser",
  );
  check(results(run).length > 0, "no denied tool result");
};
