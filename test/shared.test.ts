import { afterEach, expect, test } from "bun:test";
import { publishedApi } from "../src/shared.ts";
import { createFake, type Fake } from "./support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

test("prompt sections are appended under the product name, empty and failing ones are left out", async () => {
	fake = createFake({
		name: "sections",
		setup(_api, shared) {
			shared.promptSection("Alpha", () => "first");
			shared.promptSection("Empty", () => "  ");
			shared.promptSection("Broken", () => {
				throw new Error("boom");
			});
		},
	});
	expect(await fake.systemPrompt("BASE")).toBe("BASE\n\n# numaru\n\n## Alpha\nfirst");
	expect(fake.emitted).toEqual([{ name: "prompt_section_failed", data: { section: "Broken", error: "Error: boom" } }]);
});

test("without sections the system prompt is not touched", async () => {
	fake = createFake();
	expect(await fake.fire("before_agent_start", { systemPrompt: "BASE" })).toEqual([undefined]);
});

test("prompt sections receive the current user text without keeping it between turns", async () => {
	fake = createFake({ name: "request", setup(_api, shared) { shared.promptSection("Request", (_context, prompt) => prompt ?? ""); } });
	const results = await fake.fire("before_agent_start", { systemPrompt: "BASE", prompt: "current request" });
	expect(results[0]?.systemPrompt).toContain("## Request\ncurrent request");
	expect(await fake.systemPrompt()).toBe("BASE");
});

test("a section or service name can be defined once", () => {
	fake = createFake();
	const { shared } = fake;
	shared.promptSection("A", () => "a");
	expect(() => shared.promptSection("A", () => "b")).toThrow("already defined");
	shared.provide("svc", { n: 1 });
	expect(() => shared.provide("svc", {})).toThrow("already provided");
	expect(() => shared.service("missing")).toThrow("not provided");
	expect(publishedApi(shared, ["svc", "turned-off"], "9.9.9")).toEqual({ apiVersion: "9.9.9", svc: { n: 1 } });
	expect([shared.hasService("svc"), shared.hasService("turned-off")]).toEqual([true, false]);
});

test("the agent folder is found from the settings path", () => {
	fake = createFake();
	expect(fake.shared.agentDir()).toBe(`${fake.home}/.numaru/agent`);
	expect(fake.shared.configRoot()).toBe(`${fake.home}/.numaru`);
});
