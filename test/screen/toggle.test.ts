import { expect, test } from "bun:test";
import { createFake } from "../support/fake-api.ts";
import { screen } from "../../src/screen/index.ts";
test("off or malformed settings register no tool, only a command that says why", async () => {
  for (const [settings, reason] of [
    [{ enabled: false }, "disabled"],
    [{ enabled: "true" }, "invalid_settings"],
    [{ enabled: 1 }, "invalid_settings"],
    [{ enabled: null }, "invalid_settings"],
    [{ enabled: true, intervention: "stop" }, "invalid_settings"],
    [{ enabled: true, other: 1 }, "invalid_settings"],
  ] as const) {
    const a = createFake();
    try {
      a.setSettings("screen", settings);
      screen.setup(a.api, a.shared);
      expect([a.tools.size, [...a.commands.keys()]]).toEqual([0, ["screen"]]);
      await a.run("screen");
      expect(a.notes.at(-1)!.message).toEndWith(`(${reason})`);
      expect(a.emitted).toEqual([]);
    } finally {
      a.dispose();
    }
  }
  const a = createFake(
    { disabled: ["screen"] },
    { ...screen, settings: { schema: {}, defaults: { enabled: true } } },
  );
  expect(a.tools.size + a.commands.size).toBe(0);
  a.dispose();
});
test("no prompt, no user grant by file tool, stopped before first use", async () => {
  const a = createFake();
  try {
    a.setSettings("screen", { enabled: true });
    screen.setup(a.api, a.shared);
    expect(await a.systemPrompt()).toBe("BASE");
    expect(
      await a.fire("tool_call", {
        toolName: "write",
        toolCallId: "x",
        input: { path: "screen/app-consent.json" },
      }),
    ).toContainEqual({
      block: true,
      reason: "Screen access can only be granted by the user.",
    });
    await a.run("screen-stop");
    expect(
      (await a.call("screen", { action: "status", args: {} })).content[0]?.text,
    ).toContain("Stopped");
    await a.run("screen-resume");
    expect(
      (await a.call("screen", { action: "status", args: {} })).content[0]?.text,
    ).toContain("main session");
    await a.fire("session_start", { reason: "startup" });
    expect(
      (await a.call("screen", { action: "status", args: {} })).content[0]?.text,
    ).toContain("guard");
  } finally {
    a.dispose();
  }
});
