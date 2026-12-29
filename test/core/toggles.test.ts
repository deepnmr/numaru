import { afterEach, expect, test } from "bun:test";
import type { FeatureModule } from "../../src/contract.ts";
import { waiting } from "../../src/core/waiting.ts";
import { memoryJobFeatures } from "../../src/features.ts";
import type { FeaturesService } from "../../src/services.ts";
import { applyDisabled, composeSettings } from "../../src/shared.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

const demo = (name: string): FeatureModule => ({
  name,
  setup(api, shared) {
    api.registerTool({
      name: `${name}_tool`,
      description: name,
      parameters: { type: "object" },
      execute: async () => ({ content: [] }),
    });
    api.registerCommand(`${name}-command`, { run() {} });
    api.on("agent_end", () => {
      api.emit(`${name}_hook`, {});
    });
    shared.promptSection(name, () => name);
  },
});

test("a feature named in disabled registers no tool, command, hook or prompt section; the others work", async () => {
  fake = createFake(
    { disabled: ["beta"] },
    waiting,
    demo("alpha"),
    demo("beta"),
  );
  expect([...fake.tools.keys()]).toEqual(["alpha_tool"]);
  expect([...fake.commands.keys()]).toEqual(["alpha-command"]);
  await fake.fire("agent_end", {});
  expect(fake.emitted.map((entry) => entry.name)).toEqual(["alpha_hook"]);
  expect(await fake.systemPrompt("BASE")).toBe(
    "BASE\n\n# numaru\n\n## alpha\nalpha",
  );
  const service = fake.shared.service<FeaturesService>("features");
  expect([service.active(), service.off(), service.problems()]).toEqual([
    ["waiting", "alpha"],
    ["beta"],
    [],
  ]);
});

test("unknown names and features that cannot be turned off are reported, not obeyed", () => {
  fake = createFake(
    { disabled: ["nope", "waiting", 7] },
    waiting,
    demo("alpha"),
  );
  const service = fake.shared.service<FeaturesService>("features");
  expect(service.active()).toEqual(["waiting", "alpha"]);
  expect(service.problems().map((problem) => problem.message)).toEqual([
    '"nope" is not a feature that can be turned off',
    '"waiting" is not a feature that can be turned off',
  ]);
});

test("the limits of a background job over the memory cannot be turned off", () => {
  const off = memoryJobFeatures.map((module) => module.name);
  expect(applyDisabled(memoryJobFeatures, off).active.map((module) => module.name)).toContain("memory-job");
});

test("the settings schema has the disabled list and a non-list value turns nothing off", () => {
  const { schema, defaults } = composeSettings([waiting]);
  expect((schema.properties as Record<string, unknown>).disabled).toEqual({
    type: "array",
    maxItems: 64,
    items: { type: "string", minLength: 1, maxLength: 40 },
  });
  expect((defaults as Record<string, unknown>).disabled).toEqual([]);
  expect(applyDisabled([waiting, demo("alpha")], "alpha").off).toEqual([]);
});
