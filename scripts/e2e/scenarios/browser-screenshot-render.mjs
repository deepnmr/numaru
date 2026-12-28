import { readFileSync } from "node:fs";
import { check } from "../lib.mjs";
import { configure, steps, op, results, parsed } from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const run = await steps(world, [
    op("open", { url: "data:text/html,<h1>Screen</h1>" }),
    op("screenshot"),
    {
      name: "html_render",
      args: { html: "<h1>Render</h1>", width: 640, height: 480 },
    },
  ]);
  const images = results(run).filter((result) =>
    result.content.some((part) => part.type === "image"),
  );
  check(images.length === 2, "missing screenshot or render image content");
  for (const result of images) {
    const bytes = readFileSync(parsed(result).path);
    check(
      bytes.length > 100 &&
        bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
      "invalid PNG",
    );
    check(
      result.content.some(
        (part) => part.type === "image" && part.mimeType === "image/png",
      ),
      "image content shape",
    );
  }
};
