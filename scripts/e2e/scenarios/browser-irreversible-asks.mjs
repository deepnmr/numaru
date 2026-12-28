import { check } from "../lib.mjs";
import {
  configure,
  server,
  steps,
  op,
  results,
  parsed,
} from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const local = await server();
  try {
    const run = await steps(world, [
      op("open", { url: local.url }),
      op("snapshot"),
      op("click", { ref: "e4" }),
      op("snapshot"),
    ]);
    const calls = results(run);
    check(
      calls.some(
        (result) =>
          result.isError && parsed(result).message.includes("refused"),
      ),
      "irreversible action not refused without UI",
    );
    const final = parsed(calls.at(-1));
    check(
      final.text.includes("initial") && !final.text.includes("deleted"),
      "refusal changed page",
    );
  } finally {
    await local.close();
  }
};
