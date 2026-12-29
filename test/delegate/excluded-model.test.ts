import { expect, test } from "bun:test";
import { models } from "../../src/models/index.ts";
import type { DelegateService } from "../../src/services.ts";
import { fixture } from "./support.ts";

test("a helper does not fall back to a session model that the person excluded", async () => {
  const fake = fixture(models);
  try {
    fake.model = { provider: "p", id: "secret-1" };
    fake.models = [fake.model, { provider: "p", id: "open" }];
    fake.childScript = async () => "answered";
    const run = async () => (await fake.shared.service<DelegateService>("delegate").run([{ prompt: "x" }]))[0]!;
    fake.setSettings("models", { categories: { default: ["p/secret-1"] }, exclude: ["secret-*"] });
    const refused = await run();
    expect([refused.state, refused.error]).toEqual(["failed", expect.stringContaining("models.exclude (secret-*)") as unknown as string]);
    fake.setSettings("models", { categories: { default: ["p/secret-1", "p/open"] }, exclude: ["secret-*"] });
    expect(await run()).toMatchObject({ state: "completed", text: "answered" });
    fake.setSettings("models", { categories: {}, exclude: [] });
    expect(await run()).toMatchObject({ state: "completed", text: "answered" });
  } finally {
    fake.dispose();
  }
});
