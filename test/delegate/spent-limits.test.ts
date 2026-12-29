import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rememberMs, spentLimits } from "../../src/delegate/limits.ts";
import type { DelegateService, TaskOutcome } from "../../src/services.ts";
import { fixture } from "./support.ts";

afterEach(() => setSystemTime());

test("a spent limit is kept until the reset the provider names, else for an hour, by family for Claude models", () => {
  let now = Date.parse("2026-12-30T00:00:00Z");
  const limits = spentLimits(() => now);
  const opus = { provider: "p", id: "claude-opus-5-5" };
  limits.note(opus, "model", "Opus usage limit reached. Resets at 2026-12-30T00:20:00Z");
  expect(limits.spent({ provider: "p", id: "claude-opus-5-6" })).toContain("until 2026-12-30T00:20:00.000Z");
  expect(limits.spent({ provider: "p", id: "claude-sonnet-5" })).toBeUndefined();
  limits.note({ provider: "q", id: "m" }, "account", "insufficient_quota");
  expect(limits.spent({ provider: "q", id: "other" })).toContain("until 2026-12-30T01:00:00.000Z");
  now += 20 * 60_000;
  expect(limits.spent(opus)).toBeUndefined();
  now += rememberMs - 20 * 60_000;
  expect(limits.spent({ provider: "q", id: "m" })).toBeUndefined();
});

test("what a task found is taken in once: passed-over attempts neither count by themselves nor make it last longer", () => {
  let now = 0;
  const limits = spentLimits(() => now);
  const a = { provider: "p", id: "a" },
    b = { provider: "p", id: "b" };
  limits.settle([
    { model: a, reason: "rate_limit", limit: "unclear", error: "429 usage limit reached" },
    { model: b, reason: "rate_limit", limit: "unclear", error: "429 usage limit reached" },
    { model: { provider: "p", id: "c" }, reason: "rate_limit", limit: "account", error: "Not tried: the account at p has spent its usage limit." },
  ]);
  expect(limits.spent({ provider: "p", id: "z" })).toContain("429 usage limit reached");
  const { usable, skipped } = limits.route([a, { provider: "q", id: "x" }]);
  expect(usable).toEqual([{ provider: "q", id: "x" }]);
  expect(skipped).toMatchObject([{ model: a, reason: "rate_limit", limit: "account" }]);
  now = rememberMs - 1;
  limits.settle(skipped);
  now = rememberMs;
  expect(limits.route([a]).usable).toEqual([a]);
});

function world() {
  let chain = [
    { provider: "p", id: "claude-opus-5-5" },
    { provider: "p", id: "claude-sonnet-5" },
  ];
  const fake = fixture({
    name: "routes",
    setup(_api, shared) {
      shared.provide("models", { chain: () => chain, strict: () => false, categories: () => ["default"] });
    },
  });
  fake.models = [...chain];
  const asked: string[] = [];
  const errors: Record<string, string> = {};
  fake.childScript = (options) => {
    const name = `${options.model?.provider}/${options.model?.id}`;
    asked.push(name);
    const error = errors[name];
    if (error) throw new Error(error);
    return `answer of ${name}`;
  };
  const run = async () => (await fake.shared.service<DelegateService>("delegate").run([{ prompt: "go" }]))[0] as TaskOutcome;
  return { fake, asked, errors, run, setChain: (next: typeof chain) => void (chain = next) };
}

test("the next task of the session starts on a model whose limit is not known to be spent", async () => {
  const { fake, asked, errors, run } = world();
  try {
    errors["p/claude-opus-5-5"] = "429 You have reached your Opus usage limit.";
    expect(await run()).toMatchObject({ state: "completed", text: "answer of p/claude-sonnet-5" });
    expect(asked).toEqual(["p/claude-opus-5-5", "p/claude-sonnet-5"]);
    const next = await run();
    expect(asked.slice(2)).toEqual(["p/claude-sonnet-5"]);
    expect(next).toMatchObject({ state: "completed", requested: { provider: "p", id: "claude-opus-5-5" }, fallback: true });
    expect(next.attempts[0]).toMatchObject({ model: { id: "claude-opus-5-5" }, reason: "rate_limit", error: expect.stringContaining("an earlier task of this session") });
    setSystemTime(Date.now() + rememberMs + 1000);
    await run();
    expect(asked.at(-2)).toBe("p/claude-opus-5-5");
  } finally {
    fake.dispose();
  }
});

test("a task whose every model is known to be spent ends at once with the reason", async () => {
  const { fake, asked, errors, run, setChain } = world();
  try {
    setChain([{ provider: "p", id: "claude-opus-5-5" }]);
    errors["p/claude-opus-5-5"] = "insufficient_quota: the organization is out of credits";
    expect((await run()).state).toBe("failed");
    const next = await run();
    expect(asked).toEqual(["p/claude-opus-5-5"]);
    expect(next).toMatchObject({ state: "failed", kind: "model_chain_exhausted" });
    expect(next.error).toContain("an earlier task of this session found this usage limit spent");
    expect(next.error).toContain("Wait until then");
  } finally {
    fake.dispose();
  }
});
