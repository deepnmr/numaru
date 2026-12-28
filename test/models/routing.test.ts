import { afterEach, expect, test } from "bun:test";
import { models } from "../../src/models/index.ts";
import type { ModelsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
test("each category follows its ordered chain and unknown categories use default", async () => {
	fake = createFake(models);
	const service = fake.shared.service<ModelsService>("models");
	for (const name of ["default", "quick", "deep", "plan", "review", "explore"]) expect(service.chain(name)).toEqual([]);
	fake.setSettings("models", { categories: { default: ["p/base"], quick: ["p/fast", "q/second"], deep: ["p/deep"], plan: ["p/plan"], review: ["p/review"], explore: ["p/search"] }, mainFallback: ["p/backup"] });
	for (const [name, id] of Object.entries({ deep: "deep", plan: "plan", review: "review", explore: "search" })) expect(service.chain(name)).toEqual([{ provider: "p", id }]);
	expect(service.chain("quick")).toEqual([{ provider: "p", id: "fast" }, { provider: "q", id: "second" }]);
	expect(service.chain("unknown")).toEqual([{ provider: "p", id: "base" }]);
	expect(service.chain("toString")).toEqual(service.chain("default"));
	expect(service.strict()).toBe(false);
	fake.setSettings("models", { strictModel: true });
	expect(service.strict()).toBe(true);
	await fake.run("models");
	expect(fake.notes[0]?.message).toContain("quick: p/fast -> q/second");
	expect(fake.notes[0]?.message).toContain("main fallback: p/backup");
	expect(await fake.systemPrompt("BASE")).toBe("BASE");
});
