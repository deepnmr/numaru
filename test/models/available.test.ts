import { expect, test } from "bun:test";
import type { ModelRef } from "../../src/contract.ts";
import { fallback } from "../../src/models/fallback.ts";

const first = { provider: "p", id: "first" };
const second = { provider: "p", id: "second" };
const third = { provider: "q", id: "third" };

test("unavailable models are skipped without calls and recorded in chain order", async () => {
	const calls: (ModelRef | undefined)[] = [];
	const result = await fallback([first, second, third], [second, third], async (model) => {
		calls.push(model);
		return model?.id === "second" ? { state: "failed", text: "", error: "503", model } : { state: "completed", text: "answer", error: undefined, model };
	});
	expect(calls).toEqual([second, third]);
	expect(result.attempts.map(({ model, reason }) => ({ model, reason }))).toEqual([{ model: first, reason: "unavailable" }, { model: second, reason: "server_error" }, { model: third, reason: undefined }]);
	expect(result.requested).toEqual(first);
	expect(result.answered).toEqual(third);
	expect(result.fallback).toBe(true);
});

test("no available model fails before any call and lists every skipped model", async () => {
	let calls = 0;
	const result = await fallback([first, second], [{ provider: "other", id: "first" }], async (model) => { calls++; return { state: "completed", text: "unexpected", error: undefined, model }; });
	expect(calls).toBe(0);
	expect(result.state).toBe("failed");
	expect(result.error).toBe("p/first: unavailable: Model is unavailable in this session.\np/second: unavailable: Model is unavailable in this session.\nNot connected in this session: p. Fix: point the model chain at models this session has (/models lists the chains), sign in to the provider, or run nmr models sync to refresh the list of models.");
	expect(result.attempts.map((attempt) => attempt.reason)).toEqual(["unavailable", "unavailable"]);
	expect(result.answered).toBeUndefined();
});

test("empty chain still calls the session model even with no available list", async () => {
	let calls = 0;
	const result = await fallback([], [], async (model) => { calls++; expect(model).toBeUndefined(); return { state: "completed", text: "session", error: undefined, model: first }; });
	expect(calls).toBe(1);
	expect(result.state).toBe("completed");
	expect(result.attempts).toEqual([]);
});

test("strict mode rejects an answer after an unavailable requested model", async () => {
	const result = await fallback([first, second], [second], async (model) => ({ state: "completed", text: "replacement", error: undefined, model }), true);
	expect(result.state).toBe("failed");
	expect(result.fallback).toBe(true);
});
