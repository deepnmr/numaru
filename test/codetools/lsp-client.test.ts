import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "../support/fake-api.ts";
import { dispose, fixture, pids } from "./support.ts";

test("framed stdio diagnostics survive split multibyte and coalesced frames; disk changes send didChange", async () => {
  const fake = fixture();
  try {
    const first = await fake.call("code_diagnostics", { path: "main.ts" });
    expect(first.isError).toBeUndefined();
    expect(text(first)).toContain("main.ts:1:1 error é漢 first()");
    writeFileSync(join(fake.home, "main.ts"), "changed");
    expect(
      text(await fake.call("code_diagnostics", { path: "main.ts" })),
    ).toContain("é漢 changed");
    expect(pids(fake)).toHaveLength(1);
    const definition = await fake.call("code_definition", {
      path: "main.ts",
      line: 1,
      column: 1,
    });
    expect(
      (definition.details as { locations: unknown[] }).locations,
    ).toHaveLength(1);
    const refs = await fake.call("code_references", {
      path: "main.ts",
      line: 1,
      column: 1,
    });
    expect((refs.details as { locations: unknown[] }).locations).toHaveLength(
      3,
    );
  } finally {
    await dispose(fake);
  }
});

test("diagnostics accepts a directory and text is capped with a cut count", async () => {
  const fake = fixture();
  try {
    fake.setSettings("codetools", { maxChars: 100 });
    writeFileSync(join(fake.home, "main.ts"), "x".repeat(500));
    const result = await fake.call("code_diagnostics", { path: "." });
    expect(
      (result.details as { diagnostics: unknown[] }).diagnostics,
    ).toHaveLength(2);
    expect(text(result).length).toBeLessThanOrEqual(100);
    expect(text(result)).toMatch(/truncated \d+ characters/);
  } finally {
    await dispose(fake);
  }
});
