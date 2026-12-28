import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { createFake, text } from "../support/fake-api.ts";
import { readFileSync } from "node:fs";

test("missing executable gives install command and installer is scoped and pinned", async () => {
  const fake = createFake(browser);
  try {
    fake.setSettings("browser", {
      engine: "playwright",
      executablePath: "/missing/numaru-browser",
    });
    const result = await fake.call("browser", {
      op: "open",
      url: "about:blank",
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("nmr browser install");
    const installer = readFileSync(
      new URL("../../src/browser/cli.ts", import.meta.url),
      "utf8",
    );
    expect(installer).toContain('"--prefix", folder');
    expect(installer).toContain("`playwright-core@${playwrightVersion}`");
    expect(installer).not.toContain('"--global"');
  } finally {
    fake.dispose();
  }
});
