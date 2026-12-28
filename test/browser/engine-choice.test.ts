import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { createFake } from "../support/fake-api.ts";
import { data, browserExecutable } from "./support.ts";
import { fakeEgo } from "./fake-ego.ts";

test("auto selection, missing ego, failing ego and explicit playwright obey engine contract", async () => {
  const saved = process.env.PATH;
  try {
    for (const mode of ["installed", "absent", "fails", "explicit"] as const) {
      const fake = createFake(browser);
      const executable = fakeEgo(fake.home);
      process.env.PATH =
        mode === "absent" ? "/usr/bin:/bin" : `${executable.bin}:${saved}`;
      if (mode === "fails") process.env.NUMARU_FAKE_EGO_FAIL = "1";
      fake.setSettings("browser", {
        engine: mode === "explicit" ? "playwright" : "auto",
        executablePath: browserExecutable(),
      });
      try {
        const result = await fake.call("browser", {
          op: "open",
          url: "data:text/html,hello",
        });
        expect(data(result).engine).toBe(
          mode === "absent" || mode === "explicit" ? "playwright" : "ego",
        );
        expect(result.isError === true).toBe(mode === "fails");
        if (mode === "fails")
          expect(fake.emitted).toEqual([
            { name: "browser_loaded", data: { engine: "ego" } },
          ]);
      } finally {
        delete process.env.NUMARU_FAKE_EGO_FAIL;
        await fake.call("browser", { op: "close" });
        fake.dispose();
      }
    }
  } finally {
    process.env.PATH = saved;
  }
});
