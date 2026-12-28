import { expect, test } from "bun:test";
import { admin } from "../../src/admin/index.ts";
import { createFake } from "../support/fake-api.ts";
test("session doctor renders the shared diagnostic categories", async () => {
  const fake = createFake(admin);
  try {
    await fake.run("doctor");
    const output = fake.notes.at(-1)?.message ?? "";
    for (const name of [
      "engine",
      "layers",
      "features",
      "models",
      "opencodex",
      "language-servers",
      "ast-grep",
      "mcp",
      "settings",
      "permissions",
      "memory",
    ])
      expect(output).toContain(`${name}:`);
  } finally {
    fake.dispose();
  }
});
