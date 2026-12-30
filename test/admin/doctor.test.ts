import { afterEach, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { doctor } from "../../src/admin/doctor.ts";
import { models } from "../../src/models/index.ts";
import { installPreset } from "../../src/guard/preset.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { createMemory } from "../../src/memory/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
let fake: Fake;
afterEach(() => fake?.dispose());
const engine = (args: string[]) =>
  args[0] === "--version"
    ? "numaru 0.1.0"
    : JSON.stringify({ layers: [{ name: "numaru", state: "ready" }] });
test("doctor reports all categories, MCP count and names, features, and no failures for healthy configuration", () => {
  fake = createFake(models);
  installPreset({ agentDir: fake.shared.agentDir() });
  writePrivateFile(
    join(fake.shared.agentDir(), "mcp.json"),
    JSON.stringify({
      mcpServers: { alpha: { command: "one" }, beta: { command: "two" } },
    }),
  );
  const checks = doctor({
    root: fake.shared.configRoot(),
    modules: [models],
    engine,
    find: () => "/bin/tool",
  });
  expect(checks.map((check) => check.name)).toEqual([
    "engine",
    "layers",
    "settings",
    "features",
    "models",
    "model-settings",
    "opencodex",
    "language-servers",
    "ast-grep",
    "mcp",
    "permissions",
    "memory",
  ]);
  expect(checks.find((check) => check.name === "mcp")?.message).toBe(
    "2 servers: alpha, beta",
  );
  expect(checks.some((check) => check.status === "FAIL")).toBe(false);
  expect(checks.find((check) => check.name === "permissions")?.status).toBe(
    "OK",
  );
});
test("doctor names bad settings keys and paths, model problems, missing tools and invalid memory modes", () => {
  fake = createFake(models);
  const path = join(fake.shared.agentDir(), "layer-data/numaru/settings.json");
  writePrivateFile(
    path,
    JSON.stringify({
      models: {
        strictModel: "bad",
        categories: { default: ["missing/model"] },
      },
    }),
  );
  const note = createMemory(fake.shared.configRoot(), () => fake.home).save({
    name: "sample",
    description: "Sample",
    body: "body",
    scope: "global",
  });
  chmodSync(note.path, 0o644);
  const checks = doctor({
    root: fake.shared.configRoot(),
    modules: [models],
    engine,
    find: () => undefined,
  });
  expect(checks.find((check) => check.name === "settings")?.message).toContain(
    `${path}: $.models.strictModel`,
  );
  expect(
    checks.find((check) => check.name === "model-settings")?.message,
  ).toContain("models.categories.default[0]");
  expect(checks.find((check) => check.name === "memory")?.status).toBe("FAIL");
  expect(checks.find((check) => check.name === "opencodex")?.status).toBe(
    "WARN",
  );
});

test("an executable that is a link to a file elsewhere is found; a link to a folder is not", async () => {
  const {
    mkdtempSync,
    mkdirSync,
    symlinkSync,
    writeFileSync,
    rmSync,
    chmodSync,
  } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { findExecutable } = await import("../../src/admin/doctor.ts");
  const dir = mkdtempSync(join(tmpdir(), "numaru-find-"));
  try {
    mkdirSync(join(dir, "real"));
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "real", "tool"), "#!/bin/sh\n");
    chmodSync(join(dir, "real", "tool"), 0o755);
    symlinkSync(join(dir, "real", "tool"), join(dir, "bin", "tool"));
    symlinkSync(join(dir, "real"), join(dir, "bin", "folder"));
    expect(findExecutable("tool", join(dir, "bin"))).toBe(
      join(dir, "bin", "tool"),
    );
    expect(findExecutable("folder", join(dir, "bin"))).toBeUndefined();
    expect(findExecutable("missing", join(dir, "bin"))).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("ast-grep is found by the name the code tools run, not by sg, which is also the group command of Linux", () => {
  fake = createFake(models);
  const check = (found: string[]) =>
    doctor({ root: fake.shared.configRoot(), modules: [models], engine, find: (name) => (found.includes(name) ? `/bin/${name}` : undefined) }).find(({ name }) => name === "ast-grep");
  expect(check(["sg"])?.status).toBe("WARN");
  expect(check(["ast-grep", "sg"])).toEqual({ name: "ast-grep", status: "OK", message: "ast-grep" });
});
