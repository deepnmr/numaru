import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fixture } from "./support.ts";
import { validPng } from "../../src/image/client.ts";

test("generate saves private PNG files and image parts with answering model", async () => {
  const f = await fixture();
  try {
    const result = await f.fake.call("image_generate", {
      prompt: "red circle",
      count: 2,
      name: "Red circle",
    });
    expect(result.isError).toBeUndefined();
    const details = result.details as { paths: string[]; model: string };
    expect(details.model).toBe("answered-image");
    // The answering model differs from the requested catalog id here: the result must say so in text and details.
    const routing = result.details as {
      requested: string;
      answered: string;
      routed: boolean;
    };
    expect(routing.answered).toBe("answered-image");
    expect(routing.routed).toBe(routing.requested !== "answered-image");
    const shown = result.content.map((part) => part.text ?? "").join("\n");
    expect(shown).toContain(
      routing.routed
        ? `requested model: ${routing.requested}; answered by: answered-image`
        : "model: answered-image",
    );
    expect(details.paths).toHaveLength(2);
    for (const path of details.paths) {
      expect(dirname(realpathSync(path))).toBe(join(realpathSync(f.fake.home), ".numaru", "images"));
      expect(basename(path)).toMatch(/^red-circle-\d+-\d+\.png$/);
      expect(validPng(readFileSync(path))).toBe(true);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(result.content.filter((p) => p.type === "image")).toHaveLength(2);
    for (const args of [
      { count: 5 },
      { count: 0 },
      { size: "999x999" },
      { name: "../escape" },
      { name: "/tmp/a" },
    ])
      expect(
        (await f.fake.call("image_generate", { prompt: "x", ...args })).isError,
      ).toBe(true);
    f.fake.setSettings("image", { maxCount: 1 });
    expect(
      (await f.fake.call("image_generate", { prompt: "x", count: 2 })).isError,
    ).toBe(true);
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});
