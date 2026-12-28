import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createFake } from "../support/fake-api.ts";
import { jobPlist } from "../../src/screen/platform/launchd.ts";
import { sources } from "../../src/screen/platform/macos.ts";

test("macOS runs once with just the executable and endpoint and no persisted agent", () => {
  const xml = jobPlist(
    "org.numaru.screen.random",
    "/test/a & b",
    "/private/tmp/s",
  );
  expect(xml).toContain(
    "<string>/test/a &amp; b</string>\n<string>/private/tmp/s</string>",
  );
  expect(xml).toContain("<key>LaunchOnlyOnce</key><true/>");
  expect(xml).not.toMatch(
    /EnvironmentVariables|KeepAlive|Secret|LaunchAgents/i,
  );
  expect(() => jobPlist("test", "bad\npath", "s")).toThrow();
});

test("all commits take the real lease; repeated mutations, Busy, repair and unsafe links", () => {
  expect(readFileSync(join(sources, "Action.swift"), "utf8")).toContain(
    "try InputLock().withLease",
  );
  if (process.platform === "darwin") {
    const f = createFake();
    try {
      const testExe = join(f.home, "mutate");
      execFileSync(
        "/usr/bin/swiftc",
        [
          join(sources, "InputLock.swift"),
          join(import.meta.dirname, "mac-lease/main.swift"),
          "-o",
          testExe,
        ],
        { timeout: 15000 },
      );
      expect(
        execFileSync(testExe, [f.home], {
          encoding: "utf8",
          timeout: 2000,
        }).trim(),
      ).toBe("mutations: 4");
    } finally {
      f.dispose();
    }
  }
});
