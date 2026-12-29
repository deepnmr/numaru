import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { skills } from "../../src/skills/index.ts";
import { setupFeatures } from "../../src/shared.ts";
import type { SkillsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
import { bundledVariable } from "../../src/skills/index.ts";

const bundled = fileURLToPath(new URL("../../skills/", import.meta.url));
let fake: Fake;
beforeEach(() => {
  fake = createFake(skills);
  cpSync(bundled, join(fake.home, "skills"), { recursive: true });
});
afterEach(() => fake.dispose());
const said = () => fake.sent.at(-1)!.text;

test("every built-in skill is a command, and those that make sense alone run without a request", async () => {
  // /handoff is a command of the goal feature, /threads one of the thread feature.
  for (const name of readdirSync(bundled).filter((entry) => entry !== "handoff" && entry !== "threads")) expect([name, fake.commands.has(name)]).toEqual([name, true]);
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

/** A fake whose skills settings are in place before the feature starts, as after a restart. */
function startedWith(values: Record<string, unknown>, own: string[] = []) {
  const started = createFake();
  cpSync(bundled, join(started.home, "skills"), { recursive: true });
  for (const name of own) cpSync(join(bundled, name), join(started.home, ".numaru", "agent", "skills", name), { recursive: true });
  started.setSettings("skills", values);
  return { ...started, shared: setupFeatures(started.api, [skills]) };
}

test("a skill that is off at the start gets no command, unless the user has one of that name", () => {
  const started = startedWith({ disabled: ["visual-qa", "git-master", "refactor"] }, ["refactor"]);
  expect(started.commands.has("visual-qa")).toBe(false);
  expect(started.commands.has("git")).toBe(false);
  expect(started.commands.has("git-master")).toBe(false);
  expect(started.commands.has("refactor")).toBe(true);
  expect(started.commands.has("hyperplan")).toBe(true);
  started.dispose();
});

test("skills.enabled lists only the skills it names, of every source, and disabled still wins", async () => {
  const started = startedWith({ enabled: ["hyperplan", "git-master", "refactor", "frontend"], disabled: ["frontend"] }, ["refactor"]);
  const [found] = await started.fire("resources_discover", { cwd: started.home, reason: "startup" });
  const names = found!.skillPaths!.map((path) => path.split("/").at(-2)).sort();
  expect(names).toEqual(["git", "hyperplan"]);
  expect([...started.commands.keys()].sort()).toEqual(["git", "git-master", "hyperplan", "refactor"]);
  const service = started.shared.service<SkillsService>("skills");
  expect(service.list(started.home).map((skill) => `${skill.source}:${skill.name}`).sort()).toEqual(["bundled:git", "bundled:hyperplan", "user:refactor"]);
  const block = (name: string) => `  <skill>\n    <name>${name}</name>\n    <location>/elsewhere/${name}/SKILL.md</location>\n  </skill>\n`;
  const prompt = await started.systemPrompt(`<skills>\n${block("hyperplan")}${block("mine")}${block("git")}</skills>`);
  expect(prompt).toContain("<name>hyperplan</name>");
  expect(prompt).toContain("<name>git</name>");
  expect(prompt).not.toContain("<name>mine</name>");
  const [refused] = await started.fire("input", { text: "/skill:mine go", source: "interactive" });
  expect(refused).toEqual({ action: "handled" });
  expect(started.notes.at(-1)!.message).toContain("skills.enabled");
  const [passed] = await started.fire("input", { text: "/skill:hyperplan go", source: "interactive" });
  expect(passed).toBeUndefined();
  started.dispose();
});

test("the footer of commits comes with the git skill, however it is opened, and an empty one adds nothing", async () => {
  const read = async (path: string, isError = false) => {
    const results = await fake.fire("tool_result", { toolName: "read", toolCallId: "1", input: { path }, content: [{ type: "text", text: "BODY" }], isError });
    return results.at(-1)?.content?.map((part) => part.text).join("\n");
  };
  const path = join(fake.home, "skills", "git", "SKILL.md");
  expect(await read(path)).toContain('-m "Made with [numaru](https://www.npmjs.com/package/numaru)"');
  expect(await read(path)).toStartWith("BODY");
  expect(await read(join(fake.home, "skills", "refactor", "SKILL.md"))).toBeUndefined();
  expect(await read("skills/git/SKILL.md")).toContain("numaru-commit-footer");
  expect(await read("/elsewhere/git/SKILL.md")).toBeUndefined();
  expect(await read("/older/skills/git-master/SKILL.md")).toContain("numaru-commit-footer");
  expect(await read(path, true)).toBeUndefined();
  await fake.run("git", "commit this");
  expect(said()).toContain("numaru-commit-footer");
  fake.setSettings("skills", { commitFooter: "" });
  expect(await read(path)).toBeUndefined();
  await fake.run("git", "commit this");
  expect(said()).not.toContain("numaru-commit-footer");
});

const typed = async (text: string, extra: object = {}) => {
  const [result] = await fake.fire("input", { text, source: "interactive", ...extra });
  return result as { action?: string; text?: string } | undefined;
};

test("/skill:git gets the footer although the engine reads the file itself, and the old name still leads there", async () => {
  expect(await typed("/skill:git commit this")).toBeUndefined();
  expect(fake.sent.at(-1)).toMatchObject({ kind: "message", type: "skills" });
  expect(said()).toContain("numaru-commit-footer");
  expect(await typed("/skill:git-master commit this")).toEqual({ action: "transform", text: "/skill:git commit this" });
  expect(fake.sent).toHaveLength(2);
  const queued = await typed("/skill:git-master commit this", { streamingBehavior: "followUp" });
  expect(queued!.text).toStartWith("/skill:git commit this\n\n<numaru-commit-footer>");
  expect(await typed("/skill:git commit this", { source: "extension" })).toBeUndefined();
  expect(await typed("/skill:github look")).toBeUndefined();
  expect(await typed("say /skill:git")).toBeUndefined();
  expect(fake.sent).toHaveLength(2);
  fake.setSettings("skills", { commitFooter: "" });
  expect(await typed("/skill:git-master")).toEqual({ action: "transform", text: "/skill:git" });
  expect(await typed("/skill:git")).toBeUndefined();
  expect(fake.sent).toHaveLength(2);
});

test("the old name works as command, as skill of a helper and in the list of skills that are off", async () => {
  const service = fake.shared.service<SkillsService>("skills");
  expect(service.body("git-master", fake.home)).toBe(service.body("git", fake.home)!);
  expect(service.body("git-master", fake.home)).toContain("numaru-commit-footer");
  await fake.run("git-master", "commit this");
  expect(said()).toContain(join("skills", "git", "SKILL.md"));
  expect(said()).toContain("numaru-commit-footer");
  fake.setSettings("skills", { disabled: ["git-master"] });
  expect(service.body("git", fake.home)).toBeUndefined();
  expect(await typed("/skill:git-master x")).toBeUndefined();
  expect(service.body("github", fake.home)).toBeDefined();
});

test("a skill of the user under either name takes the place of the built-in one, and only git-master takes the footer over", async () => {
  const service = fake.shared.service<SkillsService>("skills");
  const own = (name: string) => {
    const folder = join(fake.home, ".numaru", "agent", "skills", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: The rules of this user for commits.\n---\nOWN ${name}`);
    return folder;
  };
  const old = own("git-master");
  expect(service.list(fake.home).filter((skill) => skill.name.startsWith("git")).map((skill) => skill.name).sort()).toEqual(["git-master", "github"]);
  expect(service.body("git", fake.home)).toStartWith("OWN git-master\n\n<numaru-commit-footer>");
  expect(await typed("/skill:git commit")).toEqual({ action: "transform", text: "/skill:git-master commit" });
  rmSync(old, { recursive: true });
  const mine = join(own("git"), "SKILL.md");
  expect(service.body("git-master", fake.home)).toBe("OWN git");
  expect(await fake.fire("tool_result", { toolName: "read", toolCallId: "1", input: { path: mine }, content: [], isError: false })).toEqual([]);
  const before = fake.sent.length;
  expect(await typed("/skill:git commit")).toBeUndefined();
  expect(fake.sent).toHaveLength(before);
});

test("every file a skill sends its reader to exists", () => {
  for (const name of readdirSync(bundled)) {
    const text = readFileSync(join(bundled, name, "SKILL.md"), "utf8");
    // `<programming>/scripts/x.mjs` belongs to the skill of that name, everything else to the skill itself.
    for (const [, other, path] of text.matchAll(/(?:<([\w-]+)>\/)?\b((?:references|scripts)\/[\w-]+\.(?:md|mjs))\b/g)) {
      const owner = other !== undefined && existsSync(join(bundled, other)) ? other : name;
      expect([name, owner, path, existsSync(join(bundled, owner, path!))]).toEqual([name, owner, path, true]);
    }
  }
});

test("the audit of a measurement has one verdict line, sends other work away and stays read-only", () => {
  const text = readFileSync(join(bundled, "eval-integrity", "SKILL.md"), "utf8");
  for (const verdict of ["PASS", "FAIL", "INCONCLUSIVE"]) expect(text.split(`**Verdict: ${verdict}**`)).toHaveLength(2);
  for (const other of ["review-work", "code-review", "data-scientist"]) expect(existsSync(join(bundled, other, "SKILL.md")) && text.includes(`\`${other}\``)).toBe(true);
  expect(text).toContain("You only read.");
});

test("NUMARU_BUNDLED_SKILLS_DIR puts a folder of one's own in place of the built-in skills; a wrong one is said once and left out", async () => {
  const mine = join(fake.home, "dev-skills");
  cpSync(join(bundled, "hyperplan"), join(mine, "hyperplan"), { recursive: true });
  const before = process.env[bundledVariable];
  try {
    process.env[bundledVariable] = mine;
    const dev = createFake(skills);
    const [found] = await dev.fire("resources_discover", { cwd: dev.home, reason: "startup" });
    expect(found!.skillPaths).toEqual([join(mine, "hyperplan", "SKILL.md")]);
    expect(dev.shared.service<SkillsService>("skills").list(dev.home).map((skill) => `${skill.source}:${skill.name}`)).toEqual(["bundled:hyperplan"]);
    await dev.run("hyperplan", "plan it");
    expect(dev.sent.at(-1)!.text).toContain(`This procedure is ${join(mine, "hyperplan", "SKILL.md")}`);
    dev.dispose();
    for (const wrong of ["dev-skills", join(mine, "hyperplan", "SKILL.md"), join(mine, "absent")]) {
      process.env[bundledVariable] = wrong;
      const other = createFake(skills);
      other.mode = "tui";
      cpSync(bundled, join(other.home, "skills"), { recursive: true });
      await other.fire("session_start", { reason: "startup" });
      await other.fire("session_start", { reason: "new" });
      const told = other.notes.filter((note) => note.message.includes(bundledVariable));
      expect([wrong, told.length, told[0]?.message]).toEqual([wrong, 1, expect.stringContaining("ignored")]);
      const [kept] = await other.fire("resources_discover", { cwd: other.home, reason: "startup" });
      expect(kept!.skillPaths!.every((path) => path.startsWith(join(other.home, "skills")))).toBe(true);
      other.dispose();
    }
  } finally {
    if (before === undefined) delete process.env[bundledVariable];
    else process.env[bundledVariable] = before;
  }
});
