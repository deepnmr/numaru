import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { memory } from "../../src/memory/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("private keys and token shapes in every saved field write zero files", async () => {
  fake = createFake(memory);
  const values = [
    [
      "-----BEGIN ",
      "PRIVATE KEY-----\nfixture\n-----END ",
      "PRIVATE KEY-----",
    ].join(""),
    ["AK", "IA", "A".repeat(16)].join(""),
    ["gh", "p_", "a".repeat(36)].join(""),
    ["s", "k-", "a".repeat(28)].join(""),
    ["xo", "xb-", "a".repeat(20)].join(""),
    ["Bear", "er ", "a".repeat(30)].join(""),
  ];
  for (const value of values)
    for (const field of ["name", "description", "body"]) {
      const result = await fake.call("memory", {
        op: "save",
        name: "safe-note",
        description: "Safe",
        body: "Safe",
        [field]: value,
      });
      expect(result.isError).toBe(true);
      expect(existsSync(join(fake.shared.configRoot(), "memory"))).toBe(false);
    }
  // A lower-case provider shape is also a valid note name, so the secret check must inspect names.
  const result = await fake.call("memory", {
    op: "save",
    name: ["s", "k-", "a".repeat(28)].join(""),
    description: "Safe",
    body: "Safe",
  });
  expect(result.isError).toBe(true);
  expect(existsSync(join(fake.shared.configRoot(), "memory"))).toBe(false);
});
