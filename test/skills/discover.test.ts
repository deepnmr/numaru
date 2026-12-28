import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSkills, skills } from "../../src/skills/index.ts";
import type { SkillsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
test("untrusted roots cannot publish project metadata or read skill bodies", async () => {
  fake = createFake(skills);
  const project = join(fake.home, ".numaru", "skills", "local");
  put(project, "local", "UNTRUSTED_SKILL_MARKER");
  const service = fake.shared.service<SkillsService>("skills");
  expect(service.list(fake.home)).toEqual([]);
  expect(service.body("local", fake.home)).toBeUndefined();
  const path = join(project, "SKILL.md");
  const block = `  <skill>\n    <name>local</name>\n    <description>UNTRUSTED_SKILL_MARKER</description>\n    <location>${path}</location>\n  </skill>\n`;
  const result = await fake.fire("before_agent_start", {
    systemPrompt: `BASE\n${block}`,
  });
  expect(result.at(-1)?.systemPrompt).not.toContain("UNTRUSTED_SKILL_MARKER");
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  expect(service.body("local", fake.home)).toBe(`Body from ${project}`);
});
function put(
  folder: string,
  name: string,
  description = "A useful skill for testing discovery.",
) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nBody from ${folder}`,
  );
}
test("three places, precedence, stripped body, and absent body", () => {
  fake = createFake();
  const bundled = join(fake.home, "bundled");
  const user = join(fake.home, "user");
  const project = join(fake.home, ".numaru", "skills");
  put(join(bundled, "base"), "base");
  put(join(user, "personal"), "personal");
  put(join(project, "local"), "local");
  for (const folder of [bundled, user, project])
    put(join(folder, "same"), "same");
  const service = createSkills(bundled, user, () => true);
  expect(
    service
      .list(fake.home)
      .map((entry) => entry.name)
      .sort(),
  ).toEqual(["base", "local", "personal", "same"]);
  expect(
    service.list(fake.home).find((entry) => entry.name === "same")?.source,
  ).toBe("project");
  expect(service.body("same", fake.home)).toBe(
    `Body from ${join(project, "same")}`,
  );
  expect(service.body("absent", fake.home)).toBeUndefined();
});
test("user overrides bundled; missing metadata and missing files are diagnosed with paths", () => {
  fake = createFake();
  const bundled = join(fake.home, "bundled");
  const user = join(fake.home, "user");
  put(join(bundled, "same"), "same");
  put(join(user, "same"), "same");
  for (const [name, content] of [
    ["missing-name", "---\ndescription: useful\n---\nbody"],
    ["missing-description", "---\nname: missing-description\n---\nbody"],
    ["no-front", "body"],
  ]) {
    const path = join(user, name!);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), content!);
  }
  mkdirSync(join(user, "missing-file"));
  const service = createSkills(bundled, user);
  expect(service.list(fake.home)).toHaveLength(1);
  expect(service.list(fake.home)[0]?.source).toBe("user");
  expect(service.problems(fake.home)).toHaveLength(5);
  for (const problem of service.problems(fake.home)) {
    expect(
      problem.path.startsWith(user) || problem.path.startsWith(bundled),
    ).toBe(true);
    expect(problem.message.length).toBeGreaterThan(8);
  }
});
test("module publishes the service and only adds bundled winners to engine defaults", async () => {
  fake = createFake(skills);
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  put(join(fake.home, "skills", "bundled"), "bundled");
  put(join(fake.home, ".numaru", "skills", "local"), "local");
  const service = fake.shared.service<SkillsService>("skills");
  expect(service.list(fake.home)).toHaveLength(2);
  const results = await fake.fire("resources_discover", {
    cwd: fake.home,
    reason: "startup",
  });
  expect(results[0]?.skillPaths).toEqual([
    join(fake.home, "skills", "bundled", "SKILL.md"),
  ]);
});

test("invalid default engine catalog entries are not offered to the model", async () => {
  fake = createFake(skills);
  const folder = join(fake.home, ".numaru", "agent", "skills", "missing-name");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "SKILL.md");
  writeFileSync(
    path,
    "---\ndescription: Invalid because name is absent.\n---\nbody",
  );
  const block = `  <skill>\n    <name>missing-name</name>\n    <description>Invalid because name is absent.</description>\n    <location>${path}</location>\n  </skill>\n`;
  const results = await fake.fire("before_agent_start", {
    systemPrompt: `BASE\n<available_skills>\n${block}</available_skills>`,
  });
  expect(results.at(-1)?.systemPrompt).not.toContain(
    "<name>missing-name</name>",
  );
  expect(
    fake.shared.service<SkillsService>("skills").problems(fake.home)[0]
      ?.message,
  ).toContain("name");
});
