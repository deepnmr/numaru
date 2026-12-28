import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { skills } from "../../src/skills/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const bundled = fileURLToPath(new URL("../../skills/", import.meta.url));
let fake: Fake;
beforeEach(() => {
  fake = createFake(skills);
  cpSync(bundled, join(fake.home, "skills"), { recursive: true });
});
afterEach(() => fake.dispose());
const said = () => fake.sent.at(-1)!.text;

test("every built-in skill is a command, and those that make sense alone run without a request", async () => {
  // /handoff is a command of the goal feature.
  for (const name of readdirSync(bundled).filter((entry) => entry !== "handoff")) expect([name, fake.commands.has(name)]).toEqual([name, true]);
  await fake.run("init-deep");
  expect(said()).toContain("without further words");
  expect(said()).toContain(join(fake.home, "skills", "init-deep", "SKILL.md"));
  await fake.run("init-deep", "--max-depth=2");
  expect(said()).toContain('"--max-depth=2"');
  await fake.run("hyperplan");
  expect(fake.notes.at(-1)!.message).toContain("Usage: /hyperplan");
  expect(fake.sent).toHaveLength(2);
});

test("a skill that is turned off is gone from catalog, commands and service; one of the user's stays", async () => {
  const own = join(fake.home, ".numaru", "agent", "skills", "refactor");
  cpSync(join(bundled, "refactor"), own, { recursive: true });
  fake.setSettings("skills", { disabled: ["visual-qa", "refactor"] });
  const [found] = await fake.fire("resources_discover", { cwd: fake.home, reason: "startup" });
  const paths = found!.skillPaths!.join("\n");
  expect(paths).not.toMatch(/visual-qa|refactor/);
  expect(paths).toContain("hyperplan");
  await fake.run("visual-qa");
  expect(fake.notes.at(-1)!.message).toContain("unavailable");
  await fake.run("refactor", "x");
  expect(said()).toContain(own);
});

test("the footer of commits comes with the git-master skill, however it is opened, and an empty one adds nothing", async () => {
  const read = async (path: string, isError = false) => {
    const results = await fake.fire("tool_result", { toolName: "read", toolCallId: "1", input: { path }, content: [{ type: "text", text: "BODY" }], isError });
    return results.at(-1)?.content?.map((part) => part.text).join("\n");
  };
  const path = join(fake.home, "skills", "git-master", "SKILL.md");
  expect(await read(path)).toContain('-m "Made with [numaru](https://www.npmjs.com/package/numaru)"');
  expect(await read(path)).toStartWith("BODY");
  expect(await read(join(fake.home, "skills", "refactor", "SKILL.md"))).toBeUndefined();
  expect(await read(path, true)).toBeUndefined();
  await fake.run("git-master", "commit this");
  expect(said()).toContain("numaru-commit-footer");
  fake.setSettings("skills", { commitFooter: "" });
  expect(await read(path)).toBeUndefined();
  await fake.run("git-master", "commit this");
  expect(said()).not.toContain("numaru-commit-footer");
});

test("every file a skill sends its reader to exists", () => {
  for (const name of readdirSync(bundled)) {
    const text = readFileSync(join(bundled, name, "SKILL.md"), "utf8");
    for (const [path] of text.matchAll(/\b(?:references|scripts)\/[\w-]+\.(?:md|mjs)\b/g)) expect([name, path, existsSync(join(bundled, name, path))]).toEqual([name, path, true]);
  }
});
