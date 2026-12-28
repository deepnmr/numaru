import { expect, test } from "bun:test";
import { blockReason, fallback, signedOut } from "../../src/models/fallback.ts";
import type { ChildResult, ModelRef } from "../../src/contract.ts";

const chain: [ModelRef, ModelRef] = [{ provider: "p", id: "first" }, { provider: "p", id: "second" }];
const answer = (model: ModelRef | undefined): Omit<ChildResult, "id"> => ({ state: "completed", text: "answer", error: undefined, model });

test("only server, limit, auth and connection errors permit fallback", () => {
	for (const text of ["500", "502", "503", "599", "Internal server error", "Service unavailable"]) expect(blockReason(text)).toBe("server_error");
	for (const text of ["429", "quota exhausted", "rate limit", "usage limit", "too many requests"]) expect(blockReason(text)).toBe("rate_limit");
	for (const text of ["401", "403", "invalid API key", "invalid key", "Unauthorized", "API Error: OAuth session expired", "No API key found for openai.", "not logged in"]) expect(blockReason(text)).toBe("auth");
	for (const text of ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "fetch failed", "socket hang up"]) expect(blockReason(text)).toBe("connection");
	for (const text of ["user abort 503", "cancelled", "context length limit 429", "context overflow", "tool error 503", "tool failed 401", "bad request", "400"]) expect(blockReason(text)).toBeUndefined();
});

test("records requested and answered models and ordered attempts for every blocking class", async () => {
	for (const [error, reason] of [["503", "server_error"], ["429", "rate_limit"], ["fetch failed", "connection"]] as const) {
		const result = await fallback(chain, chain, async (model) => model?.id === "first" ? { state: "failed", text: "", error, model } : answer(model));
		expect(result).toEqual({ state: "completed", text: "answer", error: undefined, requested: chain[0], answered: chain[1], fallback: true, attempts: [{ model: chain[0], error, reason }, { model: chain[1], error: undefined, reason: undefined }] });
	}
});

const notFound = [
  '404 {"error":{"code":"model_not_found","message":"gone"}}',
  "The model `gpt-9` does not exist or you do not have access to it. (401)",
  "unknown provider for model x",
  '{"type":"error","error":{"type":"not_found_error","message":"model: claude-old"}}',
  "models/gemini-1 is not found for API version v1",
  '404: {"message":"The requested model is not available from the provider.","type":"upstream_error"}',
  "The 'gpt-0' model is not supported when using Codex with a ChatGPT account.",
];
test("a model the provider does not serve moves on, also to a model of the same provider", async () => {
  for (const error of notFound) {
    expect(blockReason(error)).toBe("model_not_found");
    const result = await fallback(chain, chain, async (model) => model?.id === "first" ? { state: "failed", text: "", error, model } : answer(model));
    expect(result).toMatchObject({ state: "completed", answered: chain[1] });
  }
  for (const text of ["404 page not found", "not_found_error: file x", "the file does not exist"]) expect(blockReason(text)).toBeUndefined();
});

test("a request too large for the model moves on only when the model had done nothing", async () => {
  const start = "Model x cannot start: context window 100000 tokens is 611 tokens short of the 100611-token minimum";
  expect(blockReason(start)).toBe("context_too_small");
  for (const error of ["prompt is too long: 9 tokens > 8 maximum", "Your input exceeds the context window of this model", "context_length_exceeded"]) {
    expect(blockReason(error)).toBeUndefined();
    expect(blockReason(error, true)).toBe("context_too_small");
    for (const untouched of [true, false]) {
      const result = await fallback(chain, chain, async (model) => model?.id === "first" ? { state: "failed", text: "", error, model, untouched } : answer(model));
      expect(result.state).toBe(untouched ? "completed" : "failed");
    }
  }
});

test("after a refused login the other models of that provider are not asked", async () => {
  const other = { provider: "q", id: "third" };
  const asked: string[] = [];
  const run = (error: string) => fallback([...chain, other], [...chain, other], async (model) => {
    asked.push(model!.id);
    return model?.id === "first" ? { state: "failed", text: "", error, model } : answer(model);
  });
  const result = await run("401 invalid api key");
  expect(asked).toEqual(["first", "third"]);
  expect(result.answered).toEqual(other);
  expect(result.attempts.map((item) => item.reason)).toEqual(["auth", "auth", undefined]);
  expect(result.attempts[1]!.error).toContain("Not tried");
  // This account may not use one model; its other models are fine.
  expect((await run("403 your organization may not use this model")).answered).toEqual(chain[1]);
});

test("only an answer about the account closes a provider", () => {
  const model = { provider: "p", id: "big-1" };
  for (const text of ["401", "OAuth session expired", "No API key found for p.", "403 your subscription has ended", "Authentication is required"]) expect(signedOut(text, model)).toBe(true);
  for (const text of ["403", "403 token may not use big-1", "Proxy Authentication Required (407)", "Authentication required for this model", "429 account limit", "401 model_not_found"]) expect(signedOut(text, model)).toBe(false);
});

test("all failures report every model and reason in order", async () => {
	const result = await fallback(chain, chain, async (model) => ({ state: "failed", text: "", error: model?.id === "first" ? "503" : "429", model }));
	expect(result.state).toBe("failed");
	expect(result.error).toBe("p/first: server_error: 503\np/second: rate_limit: 429");
	expect(result.answered).toBeUndefined();
});

test("strict mode rejects a replacement answer, including replacement within an attempt", async () => {
	const result = await fallback(chain, chain, async (model) => model?.id === "first" ? { state: "failed", text: "", error: "503", model } : answer(model), true);
	expect(result.state).toBe("failed");
	expect(result.fallback).toBe(true);
	expect(result.error).toContain("Strict model");
	expect((await fallback(chain, chain, async () => answer(chain[1]), true)).state).toBe("failed");
	expect((await fallback(chain, chain, async (model) => answer(model), true)).fallback).toBe(false);
});

test("ordinary errors and cancellation stop immediately; empty chain uses session model", async () => {
	for (const state of ["failed", "cancelled", "interrupted"] as const) {
		let count = 0;
		const result = await fallback(chain, chain, async (model) => { count++; return { state, text: "", error: "context overflow 503", model }; });
		expect(count).toBe(1);
		expect(result.state).toBe(state);
	}
	const result = await fallback([], [], async (model) => { expect(model).toBeUndefined(); return answer(chain[0]); });
	expect(result.requested).toBeUndefined();
	expect(result.answered).toEqual(chain[0]);
	expect(result.fallback).toBe(false);
});
