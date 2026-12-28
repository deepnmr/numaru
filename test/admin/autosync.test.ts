import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { autoSync } from "../../src/admin/models.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
let fake: Fake;
afterEach(() => fake?.dispose());
const exported = {
  providers: {
    opencodex: {
      baseUrl: "http://127.0.0.1:8000/v1",
      apiKey: "opencodex",
      api: "openai-completions",
      models: [{ id: "test" }],
    },
  },
};
test("automatic sync calls export only when due and observes disabled and age settings", async () => {
  fake = createFake();
  const agentDir = fake.shared.agentDir();
  let calls = 0;
  const run = async () => {
    calls++;
    return { code: 0, stdout: JSON.stringify(exported) };
  };
  expect((await autoSync(agentDir, run)).status).toBe("synced");
  expect((await autoSync(agentDir, run)).status).toBe("skipped");
  expect(calls).toBe(1);
  writePrivateFile(
    join(agentDir, "layer-data/numaru/settings.json"),
    JSON.stringify({ models: { sync: { auto: false, maxAgeHours: 0 } } }),
  );
  expect((await autoSync(agentDir, run)).status).toBe("skipped");
  expect(calls).toBe(1);
  writePrivateFile(
    join(agentDir, "layer-data/numaru/settings.json"),
    JSON.stringify({ models: { sync: { maxAgeHours: 0 } } }),
  );
  expect((await autoSync(agentDir, run)).status).toBe("unchanged");
  expect(calls).toBe(2);
});
test("a missing exporter warns only when opencodex is configured; a failing one always warns", async () => {
  const missing = async () => ({ code: 127, stdout: "" });
  fake = createFake();
  const agentDir = fake.shared.agentDir();
  // A new user without opencodex: nothing to warn about at every start.
  const fresh = await autoSync(agentDir, missing);
  expect(fresh.status).toBe("skipped");
  expect(fresh.reason).toBeUndefined();
  // An explicit "nmr models sync" still says why nothing was synced.
  expect((await autoSync(agentDir, missing, false)).reason).toBeString();
  // An exporter that runs and fails is a real error for everyone.
  expect(
    (await autoSync(agentDir, async () => ({ code: 1, stdout: "" }))).reason,
  ).toBe("Model export failed.");
  const configured: [string, string][] = [
    ["layer-data/numaru/settings.json", '{"models":{"sync":{"auto":true}}}'],
    ["layer-data/numaru/settings.json", '{"models":{"sync":{"command":"ocx"}}}'],
    ["settings.json", '{"defaultProvider":"opencodex","defaultModel":"test"}'],
    ["models.json", JSON.stringify(exported)],
  ];
  for (const [file, body] of configured) {
    fake.dispose();
    fake = createFake();
    const dir = fake.shared.agentDir();
    writePrivateFile(join(dir, file), body);
    expect((await autoSync(dir, missing)).reason).toBe(
      "Model export command is unavailable.",
    );
  }
});
