import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRef } from "../../src/contract.ts";
import { excludedBy } from "../../src/models/exclude.ts";
import { models } from "../../src/models/index.ts";
import { declaredModels } from "../../src/models/declared.ts";
import { createProfile, resolveProfile } from "../../src/models/profile.ts";
import type { ModelsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());
const ref = (text: string): ModelRef => ({ provider: text.slice(0, text.indexOf("/")), id: text.slice(text.indexOf("/") + 1) });
const first = (active: string, known: string[], profiles = {}, declared: { provider: string; ids: string[] }[] = []) => {
  const found = resolveProfile(active, profiles, known.map(ref), declared);
  return found.found ? found.choices.map(({ model }) => `${model.provider}/${model.id}`) : found.reason;
};

test("a pattern keeps a model out by its whole name or by its id under any provider, whatever the case", () => {
  expect(excludedBy("anthropic/claude-fable-5-1", ["claude-fable-*"])).toBe("claude-fable-*");
  expect(excludedBy("openrouter/anthropic/claude-fable-5-1", ["CLAUDE-FABLE-*"])).toBe("CLAUDE-FABLE-*");
  expect(excludedBy("openrouter/anthropic/x", ["anthropic/*"])).toBe("anthropic/*");
  expect(excludedBy("openai/gpt-6x2-sol", ["gpt-6.2-sol"])).toBeUndefined();
  expect(excludedBy("openai/gpt-6.2-sol", ["  ", "openai/gpt-6.2-sol"])).toBe("openai/gpt-6.2-sol");
  expect(excludedBy("openai/gpt-6.2-sol", ["openai"])).toBeUndefined();
  expect(excludedBy("openai/gpt-6.2-sol", undefined)).toBeUndefined();
});

test("a line that names the newest of a family takes a newer member, never an older, a preview or a dated one", () => {
  expect(first("daily-normal", ["anthropic/claude-opus-5-6", "anthropic/claude-opus-5-7"])[0]).toBe("anthropic/claude-opus-5-7");
  expect(first("daily-normal", ["anthropic/claude-opus-5.8", "anthropic/claude-opus-5-6"])[0]).toBe("anthropic/claude-opus-5.8");
  expect(first("daily-normal", ["anthropic/claude-opus-5-5", "anthropic/claude-fable-5-2"])).toEqual(["anthropic/claude-fable-5-2"]);
  expect(first("daily-normal", ["anthropic/claude-opus-5-9-preview", "anthropic/claude-opus-5-9-20270101", "anthropic/claude-opus-5-6"])).toEqual(["anthropic/claude-opus-5-6"]);
  expect(first("daily-normal", ["kimi-coding/k3.2-pro"])).toEqual(["kimi-coding/k3.2-pro"]);
  // Older members that a profile names on purpose stay pinned, in own profiles too.
  expect(first("mine", ["openai/gpt-6.1-sol", "openai/gpt-6.5-sol"], { mine: { models: ["openai/gpt-6.1-sol"] } })).toEqual(["openai/gpt-6.1-sol"]);
  expect(first("mine", ["openai/gpt-6.2-sol", "openai/gpt-6.5-sol"], { mine: { models: ["openai/gpt-6.2-sol"] } })).toEqual(["openai/gpt-6.5-sol", "openai/gpt-6.2-sol"]);
  expect(first("mine", ["openrouter/anthropic/claude-opus-5-9", "anthropic/claude-opus-5-6"], { mine: { models: ["claude-opus-5-6"] } })[0]).toBe("anthropic/claude-opus-5-6");
});

test("a built-in line goes on to declared providers last, only on the id it names", () => {
  const declared = [{ provider: "mine", ids: ["claude-opus-5-6", "other"] }];
  expect(first("daily-normal", ["mine/claude-opus-5-6"], {}, declared)).toEqual(["mine/claude-opus-5-6"]);
  expect(first("daily-normal", ["anthropic/claude-opus-5-6", "mine/claude-opus-5-6"], {}, declared).slice(0, 2)).toEqual(["anthropic/claude-opus-5-6", "mine/claude-opus-5-6"]);
  expect(first("daily-normal", ["mine/claude-opus-5-6"])).toContain("none of its models is connected");
  expect(first("daily-normal", ["mine/claude-opus-5-6-custom"], {}, [{ provider: "mine", ids: ["claude-opus-5-6-custom"] }])).toContain("none of its models is connected");
  expect(first("own", ["mine/claude-opus-5-6"], { own: { models: ["anthropic/claude-opus-5-6"] } }, declared)).toContain("none of its models is connected");
});

test("only providers of the models file that declare models count, in the order of the file", () => {
  fake = createFake();
  const dir = join(fake.home, "agent");
  expect(declaredModels(dir)).toEqual([]);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "models.json");
  writeFileSync(file, JSON.stringify({ providers: { zed: { models: [{ id: "z1" }, { name: "no id" }] }, base: { baseUrl: "https://example.invalid" }, none: { models: [] }, alpha: { models: [{ id: "a1" }] } } }));
  expect(declaredModels(dir)).toEqual([{ provider: "zed", ids: ["z1"] }, { provider: "alpha", ids: ["a1"] }]);
  writeFileSync(file, "{ broken");
  expect(declaredModels(dir)).toEqual([]);
});

test("excluded models leave the profile and the chains of the categories, and the table says by which pattern", async () => {
  fake = createFake(models, createProfile(() => ["node", "nmr"]));
  fake.mode = "tui";
  fake.models = ["fake/main", "anthropic/claude-opus-5-6", "anthropic/claude-fable-5-2", "b/two"].map(ref);
  fake.setSettings("models", { exclude: ["claude-opus-*"], categories: { deep: ["anthropic/claude-opus-5-6", "b/two"] } });
  await fake.run("profile", "daily-normal");
  expect(fake.model).toEqual(ref("anthropic/claude-fable-5-2"));
  expect(fake.notes.at(-1)!.message.split("\n").slice(1)).toEqual([
    "  excluded    claude-opus-5-6 (exclude: claude-opus-*)",
    "  applied     anthropic/claude-fable-5-2",
    "  not-reached kimi-k3.1-pro",
  ]);
  const routing = fake.shared.service<ModelsService>("models");
  expect(routing.chain("deep")).toEqual([ref("b/two")]);
  fake.setSettings("models", { exclude: [] });
  expect(routing.chain("deep")).toEqual([ref("anthropic/claude-opus-5-6"), ref("b/two")]);
});
