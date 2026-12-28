import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import type { FeatureModule, JsonSchema } from "../../src/contract.ts";
import { checkedWords, repair } from "../../src/core/schema.ts";
import { features } from "../../src/features.ts";
import type { FeaturesService } from "../../src/services.ts";
import { models } from "../../src/models/index.ts";
import { agentDirOf, composeSettings, configRootOf, trustedWorkspace } from "../../src/shared.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

const nudger: FeatureModule = {
	name: "nudger",
	settings: {
		schema: {
			type: "object",
			additionalProperties: false,
			properties: { most: { type: "integer", minimum: 1, maximum: 20 }, words: { type: "array", maxItems: 3, items: { type: "string" } } },
		},
		defaults: { most: 3, words: ["default"] },
	},
	setup() {},
};
const screen = (created: Fake) => Object.assign(created, { mode: "tui" as const });
const write = (value: unknown) => writeFileSync(fake.api.settings.path(), typeof value === "string" ? value : JSON.stringify(value));
const used = () => fake.shared.settings<{ most: number; words: string[] }>("nudger");

test("repair leaves out the smallest wrong part and names each one", () => {
	const schema: JsonSchema = {
		type: "object",
		additionalProperties: false,
		properties: {
			count: { type: "integer", minimum: 1 },
			names: { type: "array", maxItems: 2, uniqueItems: true, items: { type: "string", minLength: 2 } },
			pair: { type: "object", required: ["a"], properties: { a: { type: "string" }, b: { type: "string" } } },
			free: { type: "object", additionalProperties: { type: "number" } },
		},
	};
	expect(repair({ count: 0, names: ["ok", 5, "ok", "yes", "no more"], pair: { a: 1, b: "x" }, free: { x: 1, y: "2" }, other: 1 }, schema)).toEqual({
		value: { names: ["ok", "yes"], free: { x: 1 } },
		problems: ["$.count: below minimum", "$.names: too many items", "$.names[1]: expected string", "$.names: repeated items", "$.pair.a: expected string", "$.free.y: expected number", "$.other: unknown key"],
	});
	expect(repair({ count: 2 }, schema)).toEqual({ value: { count: 2 }, problems: [] });
	expect(repair([], schema)).toEqual({ value: undefined, problems: ["$: expected object"] });
	const own = repair(JSON.parse('{"free":{"__proto__":3}}'), schema).value as { free: object };
	expect(Object.getPrototypeOf(own.free)).toBe(Object.prototype);
});

test("every word the settings schemas use is one that repair checks", () => {
	const words = new Set<string>();
	const walk = (schema: JsonSchema) => {
		for (const [word, value] of Object.entries(schema)) {
			words.add(word);
			if (word === "properties") Object.values(value as Record<string, JsonSchema>).forEach(walk);
			else if (typeof value === "object" && value !== null && !Array.isArray(value)) walk(value as JsonSchema);
		}
	};
	walk(composeSettings(features).schema);
	words.delete("description");
	expect([...words].filter((word) => !checkedWords.includes(word))).toEqual([]);
});

test("a wrong value at the start costs only itself, is told once, and does not block later changes", async () => {
	fake = screen(createFake({ disabled: ["nudger", 5] }, nudger, models));
	expect(fake.shared.service<FeaturesService>("features").off()).toEqual(["nudger"]);
	await fake.fire("session_start", { reason: "startup" });
	await fake.systemPrompt();
	expect(fake.notes.map((note) => note.message)).toEqual([`${fake.api.settings.path()}: disabled[1]: expected string. These entries are ignored, the others are in use.`]);
	write({ disabled: ["nudger", 5], nudger: { most: 8 } });
	expect(used().most).toBe(8);
});

test("a change that breaks the file keeps the settings from before it, and a repair is taken over", async () => {
	fake = screen(createFake({ disabled: [] }, nudger));
	write({ nudger: { most: 7 } });
	expect(used().most).toBe(7);
	write({ nudger: { most: 99, words: ["new"] } });
	expect(used()).toEqual({ most: 7, words: ["default"] });
	await fake.systemPrompt();
	await fake.systemPrompt();
	expect(fake.notes).toHaveLength(1);
	expect(fake.notes[0]?.message).toContain("nudger.most: above maximum");
	expect(fake.notes[0]?.message).toContain("before this change stay in use");
	write("{ broken");
	expect(used().most).toBe(7);
	await fake.systemPrompt();
	expect(fake.notes.at(-1)?.message).toContain("is not valid JSON");
	write({ nudger: { most: 9 } });
	expect(used().most).toBe(9);
});

test("a file or folder that is not safe to read stays an error", () => {
	fake = createFake(nudger);
	fake.api.settings.get = () => {
		throw Object.assign(new Error("unsafe layer data directory"), { code: "LAYER_SETTINGS_INVALID" });
	};
	expect(() => used()).toThrow("unsafe layer data directory");
	expect(() => trustedWorkspace(fake.api, fake.home)).toThrow("unsafe");
});

test("a model without a provider and a feature nobody knows are named when the session starts", async () => {
	fake = screen(createFake({ disabled: ["todos"] }, models));
	fake.setSettings("models", { categories: { quick: ["gpt-5-mini"] } });
	await fake.fire("session_start", { reason: "startup" });
	expect(fake.notes).toHaveLength(1);
	for (const part of ['"todos" is not a feature', "models.categories.quick[0]", "anthropic/gpt-5-mini"]) expect(fake.notes[0]?.message).toContain(part);
});

test("a moved agent folder holds everything itself; the usual one shares its parent", () => {
	fake = createFake();
	const at = (path: string) => agentDirOf({ ...fake.api, settings: { ...fake.api.settings, path: () => path } });
	expect(at("/tmp/isolated/layer-data/numaru/settings.json")).toBe("/tmp/isolated");
	expect(at("/srv/agent/layer-data/numaru/settings.json")).toBe("/srv/agent");
	expect(() => at("/somewhere/settings.json")).toThrow("cannot tell the agent folder");
	expect(configRootOf("/x/.numaru/agent")).toBe("/x/.numaru");
	expect(configRootOf("/tmp/isolated")).toBe("/tmp/isolated");
	expect(configRootOf("/srv/agent")).toBe("/srv/agent");
});
