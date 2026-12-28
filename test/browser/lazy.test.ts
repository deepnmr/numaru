import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { createFake } from "../support/fake-api.ts";

test("setup and status import no backend and add zero prompt characters", async () => {
  const fake = createFake(browser);
  try {
    expect(fake.emitted).toEqual([]);
    expect(await fake.systemPrompt("BASE")).toBe("BASE");
    await fake.call("browser", { op: "status" });
    expect(fake.emitted).toEqual([]);
    fake.setSettings("browser", {
      engine: "playwright",
      executablePath: "/missing/browser",
    });
    await fake.call("browser", { op: "open", url: "data:text/html,hello" });
    expect(fake.emitted).toEqual([
      { name: "browser_loaded", data: { engine: "playwright" } },
    ]);
  } finally {
    fake.dispose();
  }
});
