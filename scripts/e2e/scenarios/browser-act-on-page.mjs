import { check } from "../lib.mjs";
import {
  configure,
  server,
  steps,
  op,
  results,
  parsed,
  text,
} from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const local = await server();
  try {
    const run = await steps(world, [
      op("open", { url: local.url }),
      op("snapshot"),
      op("click", { ref: "e3" }),
      op("snapshot"),
      op("type", { ref: "e5", text: "numaru" }),
      op("snapshot"),
      op("press", { ref: "e9", key: "Tab" }),
      op("snapshot"),
    ]);
    const snapshots = results(run)
      .map(parsed)
      .filter((value) => value.elements);
    check(
      snapshots[0].elements.some(
        (item) => item.role === "button" && item.name === "Change" && item.ref,
      ),
      "roles names refs missing",
    );
    check(snapshots[1].text.includes("clicked"), "click did not change page");
    check(
      snapshots[2].text.includes("typed:numaru"),
      "type did not change page",
    );
    check(
      !results(run).some((result) => result.isError),
      results(run).map(text).join("\n"),
    );
  } finally {
    await local.close();
  }
};
