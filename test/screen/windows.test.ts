import { expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyHelper } from "../../src/screen/platform/windows.ts";
import { transport } from "../../src/screen/transport.ts";

const helper = fileURLToPath(
  new URL("../../native/screen-helper/windows/helper.ps1", import.meta.url),
);
test("the fixed Windows script is pinned, including when checked out as CRLF", () => {
  const dir = mkdtempSync(join(tmpdir(), "screen-script-"));
  try {
    const script = readFileSync(helper, "utf8");
    expect(() => verifyHelper(helper)).not.toThrow();
    const file = join(dir, "helper.ps1");
    writeFileSync(file, script.replace(/\r?\n/g, "\r\n"));
    expect(() => verifyHelper(file)).not.toThrow();
    writeFileSync(file, script + "# changed");
    expect(() => verifyHelper(file)).toThrow("Untrusted");
    const link = join(dir, "substitution");
    symlinkSync(helper, link);
    expect(() => verifyHelper(link)).toThrow("Untrusted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("early policy refusal reports the launcher diagnosis without retrying", async () => {
  const failure = "Check execution policy";
  const faults: boolean[] = [];
  const channel = transport(
    {
      file: process.execPath,
      args: ["-e", 'process.stdin.once("data",()=>process.exit(1))'],
      cwd: tmpdir(),
      env: {},
      startupFailure: failure,
    },
    (ok) => faults.push(ok),
  );
  try {
    const result = await channel.request(
      "hello",
      { platform: "win32", clientBuild: "1" },
      new AbortController().signal,
    );
    expect(result).toEqual({
      ok: false,
      error: { code: failure, reason: failure, effect: "none" },
    });
    expect(faults).toEqual([false]);
  } finally {
    await channel.close();
  }
});
