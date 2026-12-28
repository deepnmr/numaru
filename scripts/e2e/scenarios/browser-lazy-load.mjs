import { check } from "../lib.mjs";
import { configure, steps, op } from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const unused = await world.ask("unused browser");
  check(
    !unused.events.some((event) =>
      JSON.stringify(event).includes("browser_loaded"),
    ),
    "unused browser imported backend",
  );
  const run = await steps(world, [op("open", { url: "data:text/html,lazy" })]);
  check(
    run.events.some(
      (event) =>
        event.type === "layer_event" &&
        JSON.stringify(event).includes("browser_loaded"),
    ),
    "no load event on first browser call",
  );
};
