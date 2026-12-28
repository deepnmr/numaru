import { readFileSync } from "node:fs";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";

function png(path) {
  const bytes = readFileSync(path);
  return (
    bytes.length >= 33 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0
  );
}
export default async (world) => {
  await liveWorld(world);
  world.settings({ image: { timeoutSeconds: 240 } });
  world.script([
    {
      match: "generate circle",
      toolCalls: [
        {
          name: "image_generate",
          arguments: {
            prompt: "a red circle on a white background",
            size: "256x256",
            count: 1,
            name: "red-circle",
          },
        },
      ],
    },
  ]);
  const generated = await world.ask("generate circle", { timeoutMs: 300000 });
  const first = generated.events.find(
    (e) => e.type === "tool_execution_end" && e.toolName === "image_generate",
  );
  check(
    first && !first.isError && !first.result?.isError,
    `generation: ${JSON.stringify(first ?? generated).slice(-2000)}`,
  );
  const a = first.result.details;
  check(
    a?.paths?.length === 1 && png(a.paths[0]) && a.model,
    "generated PNG and model",
  );
  check(typeof a.requested === "string" && a.answered === a.model, "the result names the requested and the answering model");
  console.log(`image generation requested=${a.requested} answered=${a.answered} routed=${a.routed} file=${a.paths[0]}`);
  world.script([
    {
      match: "edit circle",
      toolCalls: [
        {
          name: "image_edit",
          arguments: {
            prompt: "make the circle blue",
            images: [a.paths[0]],
            size: "256x256",
            name: "blue-circle",
          },
        },
      ],
    },
  ]);
  const edited = await world.ask("edit circle", { timeoutMs: 300000 });
  const second = edited.events.find(
    (e) => e.type === "tool_execution_end" && e.toolName === "image_edit",
  );
  check(
    second && !second.isError && !second.result?.isError,
    `edit: ${JSON.stringify(second ?? edited).slice(-2000)}`,
  );
  const b = second.result.details;
  check(
    b?.paths?.length === 1 && png(b.paths[0]) && b.model,
    "edited PNG and model",
  );
  check(typeof b.requested === "string" && b.answered === b.model, "the result names the requested and the answering model");
  console.log(`image edit requested=${b.requested} answered=${b.answered} routed=${b.routed} file=${b.paths[0]}`);
};
