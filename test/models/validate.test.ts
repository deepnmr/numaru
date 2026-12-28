import { afterEach, expect, test } from "bun:test";
import { models } from "../../src/models/index.ts";
import type { ModelsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
test("diagnostics name exact settings keys without throwing or rejecting empty session chains", () => {
	fake = createFake(models);
	const service = fake.shared.service<ModelsService>("models");
	expect(service.problems([])).toEqual([]);
	fake.setSettings("models", { categories: { deep: ["p/known", "p/missing", "broken"] }, mainFallback: ["p/missing", "invalid"] });
	expect(service.problems([{ provider: "p", id: "known" }]).map((problem) => problem.key)).toEqual(["models.categories.deep[1]", "models.categories.deep[2]", "models.mainFallback[0]", "models.mainFallback[1]"]);
	expect(service.problems().map((problem) => problem.key)).toEqual(["models.categories.deep[2]", "models.mainFallback[1]"]);
	expect(service.problems()[0]?.message).toContain("anthropic/broken");
	expect(service.chain("deep")).toHaveLength(2);
});
