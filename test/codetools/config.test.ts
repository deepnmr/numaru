import { expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "../support/fake-api.ts";
import { dispose, fixture, pids } from "./support.ts";

test("settings override launches the configured command and extension", async () => {
  const fake = fixture();
  try {
    expect(
      text(await fake.call("code_diagnostics", { path: "main.ts" })),
    ).toContain("é漢");
    expect(pids(fake)).toHaveLength(1);
  } finally {
    await dispose(fake);
  }
});

test("paths outside cwd and symlinks escaping cwd are refused", async () => {
  const fake = fixture();
  try {
    symlinkSync(tmpdir(), join(fake.home, "outside"));
    for (const path of ["..", "outside"])
      expect((await fake.call("code_diagnostics", { path })).isError).toBe(
        true,
      );
  } finally {
    await dispose(fake);
  }
});
