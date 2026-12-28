import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "../support/fake-api.ts";
import { dispose, fixture } from "./support.ts";

test("real ast-grep finds exactly two structural matches with file line and text", async () => {
  const fake = fixture();
  try {
    writeFileSync(
      join(fake.home, "main.ts"),
      "console.log(1);\nconsole.log(2);\nother(3);\n",
    );
    const result = await fake.call("code_search", {
      path: "main.ts",
      pattern: "console.log($A)",
      lang: "typescript",
    });
    expect(result.isError).toBeUndefined();
    expect((result.details as { matches: unknown[] }).matches).toHaveLength(2);
    expect(text(result)).toContain("main.ts:1\nconsole.log(1)");
  } finally {
    await dispose(fake);
  }
});

test("missing ast-grep gives an install instruction", async () => {
  const fake = fixture();
  const old = process.env.PATH;
  try {
    process.env.PATH = fake.home;
    const result = await fake.call("code_search", {
      path: "main.ts",
      pattern: "first()",
      lang: "typescript",
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("ast-grep");
    expect(text(result)).toContain("npm install -D @ast-grep/cli");
  } finally {
    process.env.PATH = old;
    await dispose(fake);
  }
});
