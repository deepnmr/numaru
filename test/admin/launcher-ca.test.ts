import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const template = readFileSync(fileURLToPath(new URL("../../bin/nmr", import.meta.url)), "utf8");
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "numaru-launcher-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function launch(env: Record<string, string>) {
  const node = join(dir, "node");
  writeFileSync(node, `#!/bin/sh\necho "\${NODE_USE_SYSTEM_CA-unset}"\n`);
  chmodSync(node, 0o755);
  const launcher = join(dir, "nmr");
  writeFileSync(launcher, template.replace("@NODE@", `'${node}'`).replace("@ROOT@", `'${dir}'`).replace("@ENTRY@", "'entry'"));
  chmodSync(launcher, 0o755);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_USE_SYSTEM_CA")) as Record<string, string>;
  return spawnSync(launcher, ["doctor"], { encoding: "utf8", env: { ...clean, ...env } }).stdout.trim();
}

test("Node.js reads the certificates of the system unless the user has said otherwise", () => {
  expect(launch({})).toBe("1");
  expect(launch({ NODE_USE_SYSTEM_CA: "0" })).toBe("0");
  expect(launch({ NODE_USE_SYSTEM_CA: "" })).toBe("");
});
