import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { features } from "../../src/features.ts";
import type { BranchMessage, ToolContext } from "../../src/contract.ts";
import { createFake, type Fake, text } from "../support/fake-api.ts";

let fake: Fake;
beforeEach(() => {
  fake = createFake(...features);
});
afterEach(() => fake.dispose());

const call = async (args: Record<string, unknown>, messages: BranchMessage[] = []) => {
  const base = fake.context();
  const context = { ...base, toolCallId: "t", update: () => {}, session: { ...base.session, messages: () => messages } } as ToolContext;
  const result = await fake.tools.get(args.tool === "export" ? "session_export" : "settings")!.execute(args, context);
  return { error: result.isError === true, value: JSON.parse(text(result)) };
};

test("status names the file, what differs from the defaults and what is wrong", async () => {
  fake.setSettings("browser", { engine: "playwright" });
  fake.setSettings("models", { mainFallback: ["no-slash"] });
  const { value } = await call({ op: "status" });
  expect(value.file).toEndWith("settings.json");
  expect(value.changed).toMatchObject({ "browser.engine": "playwright" });
  expect(value.changed).not.toHaveProperty("browser.executablePath");
  expect(value.features.active).toContain("admin");
  expect(value.problems.join("\n")).toContain("no-slash");
});

test("explain gives value, default, origin and the rule of one key; an unknown key names its neighbours", async () => {
  expect((await call({ op: "explain", key: "skills.disabled" })).value).toMatchObject({ value: [], default: [], from: "default", type: "array", maxItems: 64 });
  fake.setSettings("skills", { disabled: ["frontend"] });
  expect((await call({ op: "explain", key: "skills.disabled" })).value).toMatchObject({ value: ["frontend"], from: "settings file" });
  const unknown = await call({ op: "explain", key: "skills.disable" });
  expect(unknown).toMatchObject({ error: true, value: { error: "no setting skills.disable" } });
  expect(unknown.value.keys).toContain("skills.disabled");
});

test("check holds the file or proposed edits against the schema and writes nothing", async () => {
  fake.setSettings("browser", { engine: "playwright" });
  const before = readFileSync(fake.api.settings.path(), "utf8");
  expect((await call({ op: "check" })).value).toMatchObject({ ok: true, problems: [] });
  const wrong = await call({ op: "check", edits: [{ path: "browser.engine", value: "firefox" }, { path: "browser.colour", value: 1 }] });
  expect(wrong.value.ok).toBe(false);
  expect(wrong.value.problems).toContain("browser.colour: no such setting");
  expect(wrong.value.problems.join("\n")).toContain("browser.engine");
  expect((await call({ op: "check", edits: [{ path: "browser.engine", value: "ego" }] })).value).toMatchObject({ ok: true, note: "nothing was written" });
  expect(readFileSync(fake.api.settings.path(), "utf8")).toBe(before);
});

test("swaps tell the models this session used and each fallback with its time; prompt tells the sizes", async () => {
  await fake.fire("model_fallback", { from: { provider: "a", id: "big" }, to: { provider: "b", id: "small" }, reason: "rate_limit", message: "429" });
  const turns: BranchMessage[] = [
    { role: "user", text: "hi", model: undefined },
    { role: "assistant", text: "one", model: { provider: "a", id: "big" } },
    { role: "assistant", text: "two", model: { provider: "b", id: "small" } },
    { role: "assistant", text: "three", model: { provider: "b", id: "small" } },
  ];
  const { value } = await call({ op: "swaps" }, turns);
  expect(value).toMatchObject({ launchModel: "a/big", currentModel: "fake/main", turnsPerModel: { "a/big": 1, "b/small": 2 }, swaps: [{ from: "a/big", to: "b/small", reason: "rate_limit", time: expect.any(String) }] });
  expect((await call({ op: "prompt" }, turns)).value.systemPrompt).toContain("not measured yet");
  await fake.fire("before_agent_start", { systemPrompt: "x".repeat(4000) });
  expect((await call({ op: "prompt" }, turns)).value).toMatchObject({ systemPrompt: { chars: 4000, estimatedTokens: 1000 }, messages: { count: 4, chars: 13 } });
});

test("the conversation is exported to a private file, with secrets masked", async () => {
  const secret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const turns: BranchMessage[] = [
    { role: "user", text: `use <b>${secret}</b>`, model: undefined },
    { role: "assistant", text: "done", model: { provider: "a", id: "big" } },
  ];
  const html = await call({ tool: "export" }, turns);
  const page = readFileSync(html.value.path, "utf8");
  expect([html.value.messages, statSync(html.value.path).mode & 0o777]).toEqual([2, 0o600]);
  expect(page).toContain("&lt;b&gt;");
  expect(page).toContain("assistant (a/big)");
  expect(page).not.toContain(secret);
  const markdown = await call({ tool: "export", format: "markdown" }, turns);
  expect(markdown.value.path).toEndWith(".md");
});
