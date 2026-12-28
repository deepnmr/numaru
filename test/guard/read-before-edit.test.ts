import { beforeEach, afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { guard } from "../../src/guard/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
beforeEach(() => {
  fake = createFake(guard);
  for (const file of ["old", "other"])
    writeFileSync(join(fake.home, file), "before");
  symlinkSync("old", join(fake.home, "link"));
});
afterEach(() => fake.dispose());
for (const kind of ["file", "folder", "case", "url", "unicode", "missing", "ordinary"]) {
  test(`settings approval: ${kind}`, async () => {
    fake.setSettings("guard", { readBeforeEdit: false });
    const dir = fake.shared.agentDir();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "engine.json");
    if (kind !== "missing") writeFileSync(file, "{}");
    symlinkSync(file, join(fake.home, "alias"));
    symlinkSync(dir, join(fake.home, "local settings"), "dir");
    let prompts = 0;
    fake.hasUI = true;
    Object.defineProperty(fake.answers, "confirm", { get() { prompts++; return false; } });
    const path = kind === "file" ? "alias" : kind === "case" ? join(dir, "ENGINE.json") :
      kind === "url" ? pathToFileURL(file).href : kind === "unicode" ? "local\u00a0settings/engine.json" :
      kind === "ordinary" ? "normal.txt" : "local settings/engine.json";
    const reason = await call(kind === "unicode" ? "edit" : "write", path);
    if (kind === "ordinary" || (kind === "case" && process.platform === "linux")) {
      expect(reason).toBeUndefined();
      expect(prompts).toBe(0);
    } else {
      expect(reason).toMatch(/approval/);
      expect(prompts).toBe(1);
    }
  });
}
test("direct safety settings changes need separate approval even after a read", async () => {
  for (const path of [join(fake.shared.agentDir(), "engine.json"), join(fake.shared.agentDir(), "layer-data/numaru/settings.json")]) {
    for (const tool of ["write", "edit"]) {
      await call("read", path);
      await finish("1");
      fake.hasUI = false;
      expect(await call(tool, path)).toMatch(/approval/);
      fake.hasUI = true;
      fake.answers.confirm = false;
      expect(await call(tool, path)).toMatch(/approval/);
      fake.answers.confirm = true;
      expect(await call(tool, path)).toBeUndefined();
    }
  }
});
async function call(toolName: string, path: string, toolCallId = "1") {
  const results = await fake.fire("tool_call", {
    toolName,
    toolCallId,
    input: { path },
  });
  return results.find((r) => r?.block)?.reason;
}
async function finish(toolCallId: string, isError = false) {
  await fake.fire("tool_result", {
    toolName: "read",
    toolCallId,
    isError,
    content: [],
  });
}
test("existing files require a successful read, not an attempt or an unrelated result", async () => {
  for (const tool of ["edit", "write"])
    expect(await call(tool, "old")).toMatch(/read.*first/i);
  expect(await call("write", "new")).toBeUndefined();
  await call("read", "old", "a");
  await call("read", "other", "b");
  await finish("b");
  expect(await call("edit", "other")).toBeUndefined();
  expect(await call("edit", "old")).toMatch(/read/i);
  await finish("a", true);
  await finish("a");
  expect(await call("write", "old")).toMatch(/read/i);
  fake.setSettings("guard", { readBeforeEdit: false });
  expect(await call("edit", "old")).toBeUndefined();
  expect(await call("write", "old")).toBeUndefined();
});
test("real paths persist once across resumes and do not leak to new sessions", async () => {
  for (const path of ["link", "./old"]) {
    await call("read", path);
    await finish("1");
  }
  expect(fake.entries).toHaveLength(1);
  expect(fake.entries[0]?.type).toBe("numaru:read-files");
  expect(fake.entries[0]?.data).toEqual({
    path: realpathSync(join(fake.home, "old")),
  });
  const old = fake.entries.splice(0);
  await fake.fire("session_start", { reason: "new" });
  expect(await call("edit", "old")).toMatch(/read/i);
  fake.entries.push(...old);
  await fake.fire("session_start", { reason: "resume" });
  expect(await call("edit", "old")).toBeUndefined();
  expect(await call("write", "link")).toBeUndefined();
});
