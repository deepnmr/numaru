import { afterEach, expect, test } from "bun:test";
import { models } from "../../src/models/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
test("each fallback event creates exactly one notification and one persistent entry", async () => {
	fake = createFake(models);
	const event = { from: { provider: "p", id: "first" }, to: { provider: "p", id: "second" }, reason: "server_error", message: "503" };
	await fake.fire("model_fallback", event);
	expect(fake.notes).toHaveLength(1);
	expect(fake.notes[0]?.message).toContain("p/first -> p/second");
	expect(fake.entries).toHaveLength(1);
	expect(fake.entries[0]?.type).toBe("numaru:model-fallback");
	expect(fake.entries[0]?.data).toEqual({ from: event.from, to: event.to, reason: event.reason });
	await fake.fire("model_fallback", event);
	expect(fake.notes).toHaveLength(2);
	expect(fake.entries).toHaveLength(2);
});
