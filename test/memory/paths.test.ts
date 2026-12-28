import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemory, memory, projectKey } from "../../src/memory/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
const temps: string[] = [];
afterEach(() => {
  fake?.dispose();
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

test("invalid names are refused before creating any storage or escaped files", async () => {
  fake = createFake(memory);
  for (const name of [
    "../escape",
    "a/b",
    "a\\b",
    ".hidden",
    "a..b",
    "AName",
    "a",
    "a".repeat(65),
    "/tmp/escape",
  ]) {
    for (const op of ["save", "read", "delete"]) {
      expect(
        (
          await fake.call("memory", {
            op,
            name,
            description: "Safe",
            body: "Safe",
          })
        ).isError,
      ).toBe(true);
    }
  }
  expect(readdirSync(fake.home)).toEqual([]);
});

test("symlinked folder components and entries cannot write or read outside memory", async () => {
  for (const component of [
    "memory",
    "agents",
    "identity",
    "repo",
    "notes",
    "entry",
  ]) {
    fake = createFake(memory);
    const inside = component === "notes" || component === "entry";
    // The last two lie in a repository that exists already.
    if (inside) await fake.call("memory", { op: "save", name: "first-note", description: "First", body: "First" });
    const outside = mkdtempSync(join(tmpdir(), "memory-outside-"));
    temps.push(outside);
    const root = fake.shared.configRoot();
    const scope = "project";
    const parts = ["memory", "agents", projectKey(fake.home), "repo", "notes", "safe-note.md"];
    const target = join(root, ...parts.slice(0, ["memory", "agents", "identity", "repo", "notes", "entry"].indexOf(component) + 1));
    if (component === "notes") rmSync(target, { recursive: true });
    mkdirSync(join(target, ".."), { recursive: true });
    symlinkSync(
      component === "entry" ? join(outside, "stolen.md") : outside,
      target,
    );
    expect(
      (
        await fake.call("memory", {
          op: "save",
          name: "safe-note",
          description: "Safe",
          body: "Safe",
          scope,
        })
      ).isError,
    ).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(outside, "stolen.md"))).toBe(false);
    {
      writeFileSync(join(outside, "stolen.md"), "outside marker");
      expect(
        (await fake.call("memory", { op: "read", name: "safe-note" })).isError,
      ).toBe(true);
      expect(
        (await fake.call("memory", { op: "delete", name: "safe-note" }))
          .isError,
      ).toBe(true);
      expect(existsSync(join(outside, "stolen.md"))).toBe(true);
    }
    fake.dispose();
  }
});

test("canonical project keys isolate folders and resolve aliases", () => {
  fake = createFake(memory);
  const other = join(fake.home, "other");
  mkdirSync(other);
  const alias = join(fake.home, "alias");
  symlinkSync(other, alias);
  expect(projectKey(alias)).toBe(projectKey(other));
  expect(projectKey(other)).toMatch(/^other-[a-f0-9]{12}$/);
  let cwd = fake.home;
  const service = createMemory(fake.shared.configRoot(), () => cwd);
  service.save({ name: "local-note", description: "Local", body: "only here" });
  cwd = other;
  expect(service.read("local-note")).toBeUndefined();
  expect(service.list()).toEqual([]);
});
