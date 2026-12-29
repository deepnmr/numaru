import { afterEach, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { memory, projectKey } from "../../src/memory/index.ts";
import type { MemoryService } from "../../src/services.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("memory saves markdown privately, updates, lists, reads, searches and deletes", async () => {
  fake = createFake(memory);
  const saved = await fake.call("memory", {
    op: "save",
    name: "build-notes",
    description: "Build advice",
    body: "Use the lunar marker.",
  });
  expect(saved.isError).not.toBe(true);
  const service = fake.shared.service<MemoryService>("memory");
  const note = service.list()[0]!;
  expect(note.path).toBe(
    join(
      fake.shared.configRoot(),
      "memory",
      "agents",
      projectKey(fake.home),
      "repo",
      "notes",
      "build-notes.md",
    ),
  );
  expect(readFileSync(note.path, "utf8")).toStartWith("---\ndescription: Build advice\nupdatedAt: ");
  expect(statSync(note.path).mode & 0o777).toBe(0o600);
  let dir = dirname(note.path);
  for (let i = 0; i < 4; i++) {
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    dir = dirname(dir);
  }
  expect(
    text(await fake.call("memory", { op: "read", name: note.name })),
  ).toContain("lunar marker");
  expect(text(await fake.call("memory", { op: "list" }))).toContain(
    "Build advice",
  );
  const found = await fake.call("memory", { op: "search", query: "lunar" });
  expect(text(found)).toContain("lunar marker");
  expect(text(found)).toContain(note.path);
  await fake.call("memory", {
    op: "save",
    name: note.name,
    description: "Changed",
    body: "updated",
  });
  expect(service.list()).toHaveLength(1);
  expect(service.read(note.name)?.body).toBe("updated");
  expect(
    (await fake.call("memory", { op: "delete", name: note.name })).isError,
  ).toBe(true);
  expect(service.read(note.name)?.body).toBe("updated");
  fake.hasUI = true;
  fake.answers.confirm = true;
  expect(
    text(await fake.call("memory", { op: "delete", name: note.name })),
  ).toContain("true");
  expect(service.list()).toEqual([]);
  expect(service.remove(note.name)).toBe(false);
  expect(service.read(note.name)).toBeUndefined();
});

test("project notes shadow global names and deleting reveals the global note", () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  const global = service.save({
    name: "shared-note",
    description: "Global",
    body: "world",
    scope: "global",
  });
  service.save({ name: "shared-note", description: "Project", body: "local" });
  expect(global.path).toBe(
    join(fake.shared.configRoot(), "memory", "agents", "global", "repo", "notes", "shared-note.md"),
  );
  expect(service.read("shared-note")?.body).toBe("local");
  expect(service.list()).toHaveLength(1);
  service.remove("shared-note");
  expect(service.read("shared-note")?.body).toBe("world");
});

test("search ranks distinct bilingual words with field weights, newest ties and limits", () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  service.save({
    name: "body-note",
    description: "Old",
    body: "달빛 lunar lunar lunar",
  });
  service.save({ name: "new-note", description: "New", body: "달빛 lunar" });
  service.save({
    name: "lunar-note",
    description: "달빛",
    body: "Other content",
  });
  const hits = service.search("LUNAR, 달빛 lunar!");
  expect(hits.map((hit) => [hit.note.name, hit.score])).toEqual([
    ["lunar-note", 5],
    ["new-note", 2],
    ["body-note", 2],
  ]);
  expect(hits[1]!.excerpt).toContain("달빛 lunar");
  expect(hits.every((hit) => !hit.excerpt.includes("\n"))).toBe(true);
  expect(service.search("lunar", 1)).toHaveLength(1);
  expect(service.search("missing")).toEqual([]);
});

test("tool bounds and unknown operations return errors", async () => {
  fake = createFake(memory);
  for (const args of [
    { op: "save", name: "ok", description: "", body: "" },
    { op: "save", name: "ok", description: "d".repeat(201), body: "" },
    { op: "save", name: "ok", description: "ok", body: "x".repeat(20001) },
    { op: "save", name: "ok", description: "ok", body: "", scope: "other" },
    { op: "search", query: "" },
    { op: "search", query: "ok", limit: 0 },
    { op: "search", query: "ok", limit: 101 },
    { op: "unknown" },
  ])
    expect((await fake.call("memory", args)).isError).toBe(true);
  const schema = fake.tools.get("memory")!.parameters;
  expect(schema.additionalProperties).toBe(false);
});

test("a search shows the place of the match also after letters that grow in lower case", async () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  service.save({ name: "dotted", description: "Dotted", body: `${"İ".repeat(100)} zebra here` });
  expect(service.search("zebra")[0]!.excerpt).toContain("zebra here");
});

test("a memory file that is a link, or lies below one, is never read by the search, the recall or read", async () => {
  fake = createFake(memory);
  await fake.call("memory", { op: "save", name: "plain-note", description: "Plain", body: "harmless" });
  const service = fake.shared.service<MemoryService>("memory");
  const repo = dirname(dirname(service.list()[0]!.path));
  const outside = join(fake.home, "outside");
  mkdirSync(join(outside, "deep"), { recursive: true });
  writeFileSync(join(outside, "leak.md"), "---\ndescription: Leak\n---\nOUTSIDE-WORD");
  writeFileSync(join(outside, "deep", "leak.md"), "---\ndescription: Leak\n---\nOUTSIDE-WORD");
  mkdirSync(join(repo, "reference"), { recursive: true });
  writeFileSync(join(repo, "reference", "kept.md"), "---\ndescription: Kept\n---\nOUTSIDE-WORD inside");
  mkdirSync(join(repo, "people", "deep"), { recursive: true });
  writeFileSync(join(repo, "people", "deep", "leak.md"), "---\ndescription: Leak\n---\nx");
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "commit", "-q", "--no-verify", "-m", "by hand"]);
  // Committed as plain files, then made links on disk.
  rmSync(join(repo, "reference", "kept.md"));
  symlinkSync(join(outside, "leak.md"), join(repo, "reference", "kept.md"));
  rmSync(join(repo, "people", "deep"), { recursive: true });
  symlinkSync(join(outside, "deep"), join(repo, "people", "deep"));
  symlinkSync(join(outside, "leak.md"), join(repo, "notes", "linked-note.md"));
  const everything = JSON.stringify([service.search("OUTSIDE-WORD", 100), service.documents?.(), service.list()]);
  expect(everything).not.toContain("OUTSIDE-WORD");
  expect(everything).toContain("plain-note");
  for (const name of ["reference/kept", "people/deep/leak", "linked-note"]) expect(text(await fake.call("memory", { op: "read", name }))).not.toContain("OUTSIDE-WORD");
  expect(text(await fake.call("memory", { op: "search", query: "OUTSIDE-WORD" }))).not.toContain("OUTSIDE-WORD inside");
});
