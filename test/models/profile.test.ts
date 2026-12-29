import { afterEach, expect, test } from "bun:test";
import type { ModelRef } from "../../src/contract.ts";
import { createProfile, describeRungs, namesModel, parseRung, resolveProfile, fittingLevel, settled } from "../../src/models/profile.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());
const ref = (text: string): ModelRef => ({ provider: text.slice(0, text.indexOf("/")), id: text.slice(text.indexOf("/") + 1) });
const pick = (active: string, known: string[], profiles = {}) => {
  const found = resolveProfile(active, profiles, known.map(ref));
  return found.found ? `${found.choices[0]!.model.provider}/${found.choices[0]!.model.id}` : found.reason;
};

test("a line of a profile names a provider, a model and a level", () => {
  expect(parseRung("a/b/c:high")).toEqual({ providers: ["a"], model: "b/c", level: "high" });
  expect(parseRung("a/b:high:priority")).toEqual({ providers: ["a"], model: "b", level: "high" });
  expect(parseRung("a/b:max", [ref("a/b:max")])).toEqual({ providers: ["a"], model: "b:max", level: undefined });
  expect(parseRung("m:free")).toEqual({ providers: [], model: "m:free", level: undefined });
});

test("the first connected model wins, in the order of the providers", () => {
  expect(pick("daily-normal", ["opencodex/anthropic/claude-opus-5-6", "github-copilot/claude-opus-5.6"])).toBe("github-copilot/claude-opus-5.6");
  expect(pick("daily-normal", ["opencodex/anthropic/claude-opus-5-6", "moonshotai/kimi-k3.1-pro"])).toBe("opencodex/anthropic/claude-opus-5-6");
  expect(pick("daily-normal", ["moonshotai/kimi-k3.1-pro", "openai/gpt-6.1-sol"])).toBe("moonshotai/kimi-k3.1-pro");
  expect(pick("daily-normal", ["anthropic/claude-opus-5-6-20260101"])).toBe("anthropic/claude-opus-5-6-20260101");
});

test("Kimi Code is found under its own names", () => {
  expect(pick("daily-normal", ["kimi-coding/k3", "kimi-coding/k3.1-pro"])).toBe("kimi-coding/k3.1-pro");
  expect(pick("own", ["kimi-coding/k3"], { own: { models: ["kimi-k3"] } })).toBe("kimi-coding/k3");
  expect(pick("own", ["other/k3"], { own: { models: ["kimi-k3"] } })).toContain("none of its models");
});

test("the hard-task profiles say what they are for, and Copilot is not asked for Astra", () => {
  const found = resolveProfile("geeky-heavy", {}, [ref("github-copilot/gpt-6.3-astra"), ref("openai/gpt-6.2-astra")]);
  expect(found).toMatchObject({ found: true, caution: expect.stringContaining("not for writing"), choices: [{ model: ref("openai/gpt-6.2-astra"), level: "high" }] });
  expect(pick("geeky-normal", ["github-copilot/gpt-6.3-astra"])).toContain("/login");
});

test("a gateway that republishes a model is never picked for a built-in profile", () => {
  expect(pick("daily-normal", ["openrouter/anthropic/claude-opus-5-6"])).toContain("none of its models is connected");
});

test("auto takes the first profile with a connected model", () => {
  expect(pick("auto", ["openai-codex/gpt-6.1-sol"])).toBe("openai-codex/gpt-6.1-sol");
  expect(pick("auto", ["x/y"])).toContain('profile "daily-normal"');
});

test("own profiles add to the built-in ones or replace them; a slash names one model", () => {
  const profiles = { office: { models: ["a/one", "two:low"] }, "daily-heavy": { models: [] } };
  expect(pick("office", ["b/two"], profiles)).toBe("b/two");
  expect(pick("office", ["b/one"], profiles)).toContain("a/one, two");
  expect(pick("daily-heavy", ["anthropic/claude-fable-5-1"], profiles)).toContain("lists no models");
  expect(pick("a/one", ["b/one", "a/one"])).toBe("a/one");
  expect(pick("nothing", [])).toContain("is not defined; there are: auto, daily-normal");
  expect(pick("constructor", [])).toContain("is not defined");
});

const world = (argv: string[] = [], active = "office") => {
  fake = createFake(createProfile(() => ["node", "nmr", ...argv]));
  fake.models = [ref("fake/main"), ref("b/two")];
  fake.setSettings("profile", { active, profiles: { office: { title: "Office", models: ["a/one", "b/two:high"] } } });
  return fake;
};

test("a new session without a screen starts with the profile", async () => {
  const { model, notes } = await (async () => {
    await world().fire("session_start", { reason: "startup" });
    return fake!;
  })();
  expect(model).toEqual(ref("b/two"));
  expect(notes[0]!.message).toContain("Office: b/two (not connected: a/one)");
  expect(notes[0]!.message).toContain("thinking high");
  expect(fake!.thinking).toBe("high");
  // The next lower level the model has, else its lowest.
  expect(["max", "medium", "low", "off"].map((level) => fittingLevel(level, ["low", "high"]))).toEqual(["high", "low", "low", "low"]);
  expect(fittingLevel("high", [])).toBeUndefined();
});

test("a chosen model, a terminal, an older conversation and an empty setting stay as they are", async () => {
  for (const [argv, change, reason] of [
    [["--model", "x/y"], {}, "startup"],
    [["--provider=x"], {}, "startup"],
    [[], { mode: "tui" }, "startup"],
    [[], {}, "resume"],
  ] as const) {
    Object.assign(world([...argv]), change);
    await fake!.fire("session_start", { reason });
    expect(fake!.model).toEqual(ref("fake/main"));
    fake!.dispose();
  }
  await world([], "").fire("session_start", { reason: "startup" });
  expect(fake!.model).toEqual(ref("fake/main"));
  expect(namesModel(["node", "nmr", "--", "--model"])).toBe(false);
});

test("without a setting a new session takes the first built-in profile that is connected", async () => {
  fake = createFake(createProfile(() => ["node", "nmr"]));
  fake.models = [ref("fake/main"), ref("openai-codex/gpt-6.1-sol")];
  await fake.fire("session_start", { reason: "startup" });
  expect(fake.model).toEqual(ref("openai-codex/gpt-6.1-sol"));
  fake.model = ref("fake/main");
  fake.models = [ref("fake/main")];
  await fake.fire("session_start", { reason: "startup" });
  expect(fake.model).toEqual(ref("fake/main"));
  expect(fake.notes.at(-1)).toMatchObject({ type: "info", message: expect.stringContaining("/login") });
});

test("each line of a profile is applied, without a working login, or not reached", () => {
  const known = ["a/one", "b/two", "c/three"].map(ref);
  const profiles = { lane: { models: ["x/none", "b/two", "c/three"] } };
  expect(describeRungs("lane", profiles, { known }, ref("b/two"))).toEqual([
    { model: "x/none", state: "no-login" },
    { model: "b/two", state: "applied" },
    { model: "c/three", state: "not-reached" },
  ]);
  expect(describeRungs("lane", profiles, { known }, undefined).map(({ state }) => state)).toEqual(["no-login", "no-login", "no-login"]);
  expect(describeRungs("c/three", profiles, { known }, ref("c/three"))).toEqual([{ model: "c/three", state: "applied" }]);
  expect(describeRungs("missing", profiles, { known }, undefined)).toEqual([]);
});

test("the command lists the profiles and uses one in a terminal too", async () => {
  world([], "").mode = "tui";
  await fake!.run("profile");
  expect(fake!.notes[0]!.message).toContain("office (Office): b/two");
  expect(fake!.notes[0]!.message).toContain("daily-normal (Daily · Normal): nothing connected");
  await fake!.run("profile", "office");
  expect(fake!.model).toEqual(ref("b/two"));
  expect(fake!.notes.at(-1)!.message.split("\n").slice(1)).toEqual(["  no-login    a/one", "  applied     b/two"]);
  await fake!.run("profile", "wrong");
  expect(fake!.notes.at(-1)).toMatchObject({ type: "warning" });
  expect(fake!.model).toEqual(ref("b/two"));
});

test("a login that could not be checked gets one more try; a provider without a login is passed over at once", async () => {
  const tries = (...outcomes: (Error | undefined)[]) => {
    let at = 0;
    const set = async () => {
      const outcome = outcomes[at++];
      if (outcome) throw outcome;
    };
    return { set, count: () => at };
  };
  const missing = tries(Object.assign(new Error("model a/one has no credentials"), { code: "LAYER_MODEL_NOT_FOUND" }));
  expect(await settled(missing.set, 1)).toBe("");
  expect(missing.count()).toBe(1);
  const none = tries(new Error("No API key for a/one"));
  expect(await settled(none.set, 1)).toBe("");
  const check = Object.assign(new Error("API key auth check failed for provider a\nat line 3"), { name: "ModelsError", code: "auth" });
  const passing = tries(check, undefined);
  expect(await settled(passing.set, 1)).toBeUndefined();
  expect(passing.count()).toBe(2);
  const lasting = tries(check, check);
  expect(await settled(lasting.set, 1)).toBe("API key auth check failed for provider a");
  expect(lasting.count()).toBe(2);
  expect(await settled(tries(undefined).set, 1)).toBeUndefined();
});
