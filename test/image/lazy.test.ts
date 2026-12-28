import { expect, test } from "bun:test";
import { fixture } from "./support.ts";
import { createFake } from "../support/fake-api.ts";
import { image } from "../../src/image/index.ts";
import { readFileSync } from "node:fs";

test("HTTP implementation is only imported inside execute", () => {
  const source = readFileSync(
    new URL("../../src/image/index.ts", import.meta.url),
    "utf8",
  );
  expect(source).toContain('await import("./client.ts")');
  expect(source).not.toMatch(/import .*from ["']\.\/client/);
});
test("unused tools do nothing and contribute no prompt text; disabled removes tools", async () => {
  const f = await fixture();
  try {
    await f.fake.fire("session_start", { reason: "startup" });
    expect(await f.fake.systemPrompt()).toBe("BASE");
    expect(f.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
  const fake = createFake(image, { disabled: ["image"] });
  try {
    expect(fake.tools.size).toBe(0);
  } finally {
    fake.dispose();
  }
});
