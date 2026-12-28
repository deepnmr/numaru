import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setDefaultModel } from "../../src/admin/models.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
let fake: Fake;
afterEach(() => fake?.dispose());
test("default model uses engine keys, preserves existing defaults and changes only with force", () => {
  fake = createFake();
  const dir = fake.shared.agentDir();
  expect(setDefaultModel(dir, "one/first")).toEqual({
    changed: true,
    model: "one/first",
  });
  const path = join(dir, "settings.json");
  const first = readFileSync(path, "utf8");
  expect(setDefaultModel(dir, "two/second")).toEqual({
    changed: false,
    model: "one/first",
  });
  expect(readFileSync(path, "utf8")).toBe(first);
  writePrivateFile(
    path,
    JSON.stringify({ ...JSON.parse(first), theme: "dark" }),
  );
  expect(setDefaultModel(dir, "two/second", true).changed).toBe(true);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    defaultProvider: "two",
    defaultModel: "second",
    theme: "dark",
  });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(() => setDefaultModel(dir, "invalid")).toThrow("provider/id");
});
