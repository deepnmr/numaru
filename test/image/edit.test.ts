import { expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { fixture, png } from "./support.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";

test("edit sends local references and rejects escape, symlinks, invalid types and counts", async () => {
  const f = await fixture();
  try {
    writePrivateFile(join(f.fake.home, "ref.png"), Buffer.from(png, "base64"));
    const result = await f.fake.call("image_edit", {
      prompt: "make blue",
      images: ["ref.png"],
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.stringify(f.requests[0]?.images)).toContain(
      "data:image/png;base64,",
    );
    symlinkSync("/etc/hosts", join(f.fake.home, "outside.png"));
    for (const images of [
      ["/etc/hosts"],
      ["outside.png"],
      [],
      Array(5).fill("ref.png"),
    ])
      expect(
        (await f.fake.call("image_edit", { prompt: "x", images })).isError,
      ).toBe(true);
    writePrivateFile(join(f.fake.home, "bad.png"), "invalid");
    expect(
      (await f.fake.call("image_edit", { prompt: "x", images: ["bad.png"] }))
        .isError,
    ).toBe(true);
  } finally {
    await f.close();
  }
});
