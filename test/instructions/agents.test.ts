import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { waiting } from "../../src/core/waiting.ts";
import { delegate } from "../../src/delegate/index.ts";
import { instructions } from "../../src/instructions/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

const location = { name: "location", setup: (api: Fake["api"]) => void (api.layer.dir = fileURLToPath(new URL("../../", import.meta.url))) };

test("the person is told when a project replaces an agent, once while it stays so", async () => {
  fake = createFake(waiting, location, delegate, instructions);
  fake.mode = "tui";
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  await fake.fire("session_start", { reason: "startup" });
  expect(fake.notes).toEqual([]);
  const folder = join(fake.home, ".numaru", "agents");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "worker.md"), "---\nname: worker\ndescription: Mine\ncategory: default\ntools: [read, write, web_fetch]\nreadOnly: false\n---\nDo it.");
  await fake.fire("session_start", { reason: "new" });
  await fake.fire("session_start", { reason: "new" });
  expect(fake.notes).toEqual([
    {
      type: "warning",
      message: `Agent definitions: ${join(folder, "worker.md")}: This project replaces the built-in agent "worker"; it keeps that one's limits (tools: read, write).`,
    },
  ]);
});
