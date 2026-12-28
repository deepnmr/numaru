import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { fixture, data, url } from "./support.ts";

test("dedicated private headless process closes explicitly and on shutdown", async () => {
  const fake = fixture();
  try {
    for (const shutdown of [false, true]) {
      expect(
        (await fake.call("browser", { op: "open", url })).isError,
      ).not.toBe(true);
      const state = data(await fake.call("browser", { op: "status" }));
      expect(state.profile).toBe(`${fake.shared.configRoot()}/browser/profile`);
      expect(statSync(state.profile!).mode & 0o777).toBe(0o700);
      expect(state.pid).toBeGreaterThan(0);
      process.kill(state.pid!, 0);
      if (shutdown) await fake.fire("session_shutdown", {});
      else await fake.call("browser", { op: "close" });
      expect(() => process.kill(state.pid!, 0)).toThrow();
    }
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
