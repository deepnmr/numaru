import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { codetools } from "../../src/codetools/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

export function fixture(mode = "normal"): Fake {
  const fake = createFake(codetools);
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  fake.setSettings("codetools", {
    timeoutMs: 1000,
    diagnosticsWaitMs: 200,
    servers: {
      typescript: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
          mode,
        ],
        extensions: [".ts"],
      },
    },
  });
  writeFileSync(join(fake.home, "main.ts"), "first();\nfirst();\nfirst();\n");
  writeFileSync(join(fake.home, "other.ts"), "first();\n");
  return fake;
}
export async function dispose(fake: Fake): Promise<void> {
  await fake.fire("session_shutdown", {});
  fake.dispose();
}
export function pids(fake: Fake): number[] {
  return fake.emitted
    .filter((event) => event.name === "codetools_process")
    .map((event) => (event.data as { pid: number }).pid);
}
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
