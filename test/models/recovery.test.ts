import { afterEach, expect, test } from "bun:test";
import { models } from "../../src/models/index.ts";
import { createProfile, settled } from "../../src/models/profile.ts";
import type { ModelsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

test("task and worker stages follow allowed GA releases on their provider in written order", () => {
  fake = createFake(models);
  fake.models = ["glm-5.3", "glm-5.4", "glm-5.10", "glm-6", "glm-7-preview", "glm-8-flash", "glm-5.2", "claude-opus-5.7"].map(id => ({ provider: "p", id }));
  fake.models.push({ provider: "q", id: "glm-9" });
  fake.setSettings("models", {
    categories: { deep: ["p/glm-5.2", "p/glm-5.3:high", "p/claude-opus-5-6", "q/glm-5.3"] },
    exclude: ["p/glm-6", "q/glm-5.3"],
  });
  const service = fake.shared.service<ModelsService>("models");
  expect(service.chain("deep")).toEqual([
    { provider: "p", id: "glm-5.2" },
    { provider: "p", id: "glm-5.10", level: "high" },
    { provider: "p", id: "claude-opus-5.7" },
  ]);
  expect(service.problems(fake.models).map(item => item.key)).not.toContain("models.categories.deep[2]");
});

test("temporary OAuth transport failures leave sibling models eligible, refusals close the login", () => {
  fake = createFake(models);
  const service = fake.shared.service<ModelsService>("models");
  for (const cause of ["408", "429", "503", "ECONNREFUSED", "timeout"]) {
    const error = `OAuth refresh failed: ${cause}`;
    expect(service.signedOut(error, { provider: "p", id: "a" })).toBe(false);
    expect(service.blockReason(error)).toBeDefined();
  }
  expect(service.signedOut("OAuth refresh failed: invalid_grant", { provider: "p", id: "a" })).toBe(true);
});

test("a refused refresh advances immediately, not after another login attempt", async () => {
  let calls = 0;
  const problem = await settled(async () => {
    calls++;
    throw Object.assign(new Error("invalid_grant"), { code: "oauth" });
  }, 0);
  expect(problem).toBe("");
  expect(calls).toBe(1);
});

test("a wrapped temporary refresh gets one retry without silently switching profile providers", async () => {
  fake = createFake(createProfile());
  fake.models = [{ provider: "p", id: "a" }, { provider: "q", id: "b" }];
  fake.setSettings("profile", { profiles: { work: { models: ["p/a", "q/b"] } } });
  const context = fake.context();
  const asked: string[] = [];
  context.session.model.set = async model => {
    asked.push(model.provider);
    if (model.provider === "p") throw new Error("private detail", { cause: { [Symbol.for("senpi.oauthRefreshUnavailable")]: true } });
  };
  await fake.commands.get("profile")?.run("work", context);
  expect(asked).toEqual(["p", "p"]);
  expect(fake.notes[0]?.type).toBe("warning");
  expect(JSON.stringify([fake.notes, fake.emitted])).not.toContain("private detail");
});
