import { afterEach, expect, test } from "bun:test";
import { instructions } from "../../src/instructions/index.ts";
import { workerRole } from "../../src/core/launch.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

test("how a changed setting comes into force is said for the place the session runs in", async () => {
  fake = createFake(instructions);
  const said = async (mode: Fake["mode"]) => {
    fake!.mode = mode;
    const prompt = await fake!.systemPrompt();
    return prompt.slice(prompt.indexOf("## Applying settings"));
  };
  const terminal = await said("tui");
  expect(terminal).toContain(fake.api.settings.path());
  expect(terminal).toContain("/reload");
  for (const mode of ["rpc", "print", "json"] as const) {
    const text = await said(mode);
    expect([mode, text.includes("/reload"), text.includes("no slash commands")]).toEqual([mode, false, true]);
  }
  expect(await said("rpc")).toContain("opens a new session");
  expect(await said("print")).toContain("applies to the next run");
  process.env[workerRole] = "worker";
  try {
    expect(await fake.systemPrompt()).not.toContain("Applying settings");
  } finally {
    delete process.env[workerRole];
  }
});
