import { check } from "../lib.mjs";
import { configure, server, steps, op, results } from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const local = await server();
  try {
    const run = await steps(world, [
      op("open", { url: local.url }),
      op("snapshot"),
    ]);
    check(
      !JSON.stringify(results(run)).includes("PRIVATE_PASSWORD_MARKER"),
      "password leaked",
    );
    check(run.answer.includes("Name"), "snapshot missing");
  } finally {
    await local.close();
  }
};
