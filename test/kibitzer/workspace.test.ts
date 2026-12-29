import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effective, defaults } from "../../src/kibitzer/settings.ts";
import { searchFiles } from "../../src/kibitzer/workspace.ts";

test("the project search takes patterns, honours gitignore and has a time limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-scan-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "const Port = 8080;\nport");
    writeFileSync(join(root, "ignored.txt"), "port");
    writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
    expect(await searchFiles(root, "port\\b", ".", true)).toContain("ignored.txt:1");
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    expect(await searchFiles(root, "^const \\w+ = \\d{4}")).toBe("src/a.ts:1: const Port = 8080;");
    expect(await searchFiles(root, "port", ".", true)).not.toContain("ignored");
    expect(() => searchFiles(root, "(")).toThrow();
    expect(await searchFiles(root, "port", ".", false, 0)).toContain("took too long");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a project can have its own values", () => {
  const settings = { ...defaults, projects: { "/p": { maxItems: 1, eventCaps: { prompt: 10 } } } };
  expect(effective(settings, "/p")).toMatchObject({ maxItems: 1, toolBudget: 8, eventCaps: { prompt: 10, assistant: 1500 } });
  expect(effective(settings, "/q").maxItems).toBe(2);
});
