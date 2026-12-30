import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const python = "/usr/bin/python3";
test("the Linux helper gives the front back after a failure and names a bad runtime folder", () => {
  if (process.platform === "win32" || !existsSync(python)) return;
  const run = spawnSync(
    python,
    ["-I", "-B", join(import.meta.dirname, "linux-helper/checks.py")],
    { encoding: "utf8", timeout: 30000 },
  );
  expect(run.stderr).toEndWith("OK\n");
});
