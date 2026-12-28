import { expect, test } from "bun:test";
import { chmodSync, readdirSync, statSync } from "node:fs";
import { installPreset } from "../../src/guard/preset.ts";
import { createFake } from "../support/fake-api.ts";

test("preset creates private folders and file, repairing broad modes on reinstall", () => {
  const fake = createFake();
  try {
    const agentDir = fake.shared.agentDir();
    for (let i = 0; i < 2; i++) {
      const { path } = installPreset({ agentDir });
      expect(statSync(fake.shared.configRoot()).mode & 0o777).toBe(0o700);
      expect(statSync(agentDir).mode & 0o777).toBe(0o700);
      expect(readdirSync(agentDir)).toEqual(["engine.json"]);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      if (!i) {
        chmodSync(path, 0o644);
        chmodSync(agentDir, 0o755);
      }
    }
  } finally {
    fake.dispose();
  }
});
