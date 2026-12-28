import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "../support/fake-api.ts";
import { dispose, fixture } from "./support.ts";

test("real ast-grep rewrite previews old and new text without changing any file byte", async () => {
  const fake = fixture();
  try {
    const path = join(fake.home, "main.ts");
    writeFileSync(path, "console.log(1);\nconsole.log(2);\n");
    const before = readFileSync(path);
    const result = await fake.call("code_rewrite", {
      path: "main.ts",
      pattern: "console.log($A)",
      lang: "typescript",
      rewrite: "logger.info($A)",
    });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toContain(
      "main.ts:1\nconsole.log(1)\n=> logger.info(1)",
    );
    expect((result.details as { matches: unknown[] }).matches).toHaveLength(2);
    expect(readFileSync(path)).toEqual(before);
  } finally {
    await dispose(fake);
  }
});
