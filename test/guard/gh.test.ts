import { afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ghCommand } from "../../src/guard/gh.ts";
import { guard } from "../../src/guard/index.ts";
import { skills } from "../../src/skills/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const { commands } = (await import(fileURLToPath(new URL("../../skills/github/scripts/github.mjs", import.meta.url)))) as { commands: Record<string, Record<string, unknown>> };

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

test("gh is found behind wrappers, assignments and shells up to three deep, and named with what the skill offers", () => {
  const skill = (line: string) => ghCommand(line)?.skill;
  expect(ghCommand("gh pr view 12 --repo a/b")).toEqual({ gh: "pr view", skill: "pr view", exact: true });
  expect(skill("FOO=1 env -i timeout 30 sudo -n /usr/bin/gh issue list")).toBe("issue list");
  expect(skill("cd x && nice gh run watch 7")).toBe("run wait");
  expect(skill("gh pr checks 3 --watch")).toBe("pr wait");
  expect(skill("gh api repos/a/b/pulls")).toBe("api rest");
  expect(skill("gh api graphql -f query=x")).toBe("api graphql");
  expect(skill("gh workflow run deploy.yml")).toBe("run start");
  expect(skill("gh search prs --repo a/b fix")).toBe("search issues");
  expect(ghCommand("gh workflow list")).toEqual({ gh: "workflow", skill: "run", exact: false });
  expect(skill(`bash -c 'sh -c "gh release list"'`)).toBe("release list");
  expect(skill(`bash -c 'sh -c "zsh -c \\"gh pr list\\""'`)).toBe("pr list");
  expect(skill(`bash -c "bash -c 'bash -c \\"bash -c \\\\\\"gh pr list\\\\\\"\\"'"`)).toBeUndefined();
  for (const line of [
    "GH_TOKEN=x gh pr view 1",
    "GITHUB_TOKEN=x bash -c 'gh pr view 1'",
    "gh auth login",
    "gh auth token",
    "gh alias set co 'pr checkout'",
    "gh extension install x/y",
    "gh gist create a.txt",
    "echo gh pr view",
    'git commit -m "gh pr view"',
    "cat <<'EOF' > notes.md\ngh pr view 3\nEOF",
    "node ~/.numaru/skills/github/scripts/github.mjs pr view 3 && gh pr view 3",
    "ghq get x",
  ])
    expect(ghCommand(line)).toBeUndefined();
  expect(skill("cat <<EOF > a\ntext\nEOF\ngh issue view 2")).toBe("issue view");
});

test("every command the hint names is a command of the github skill", () => {
  const named = ["pr view", "pr checks --watch", "gh run watch 1", "gh run download 1", "gh workflow run x", "gh search prs q", "gh api x"].map((line) => ghCommand(line.startsWith("gh") ? line : `gh ${line}`)!.skill);
  const exact = [
    "pr view", "pr checks", "pr list", "pr create", "pr merge", "pr comment", "pr edit", "pr ready", "pr diff", "pr close", "pr review",
    "issue view", "issue list", "issue create", "issue comment", "issue edit", "issue close", "run view", "run list", "run rerun", "run cancel",
    "release view", "release list", "release create", "repo view", "repo create", "repo edit", "repo delete", "search issues", "search code",
    "search repos", "search commits", "label list", "label create", "label delete", "secret list", "secret set", "secret delete",
    "variable list", "variable set", "variable delete", "api graphql",
  ].map((pair) => ghCommand(`gh ${pair} x`)!.skill);
  for (const target of [...named, ...exact]) {
    const [group, name] = target.split(" ");
    expect(Object.hasOwn(commands, group!) && Object.hasOwn(commands[group!]!, name!)).toBe(true);
  }
  for (const group of ["pr", "issue", "run", "workflow", "release", "repo", "search", "label", "secret", "variable"])
    expect(Object.hasOwn(commands, ghCommand(`gh ${group} unknown-thing`)!.skill)).toBe(true);
});

async function shell() {
  fake = createFake(guard, skills);
  const folder = join(fake.home, "skills", "github");
  mkdirSync(join(folder, "scripts"), { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "---\nname: github\ndescription: GitHub work\n---\nbody\n");
  const ran = async (command: string, toolName = "bash") => {
    const before = fake!.sent.length;
    const changed = (await fake!.fire("tool_result", { toolName, toolCallId: "c", input: { command }, content: [{ type: "text", text: "out" }], isError: false })).filter(Boolean);
    expect(changed).toEqual([]);
    return fake!.sent.slice(before);
  };
  return { fake, folder, ran };
}

test("one quiet line after the first such command of a session, with the skill's own path; a setting or a disabled skill leaves it out", async () => {
  const { fake, folder, ran } = await shell();
  expect(await ran("ls")).toEqual([]);
  const first = await ran("gh pr view 4");
  expect(first).toHaveLength(1);
  const line = first[0]!.text;
  expect(line).toStartWith("numaru: for gh pr view, the github skill has node ");
  expect(line).toContain(`${realpathSync(folder)}/scripts/github.mjs pr view`);
  expect(line).not.toContain("\n");
  expect(await ran("gh issue list")).toEqual([]);
  await fake.fire("session_start", { reason: "new" });
  expect((await ran("gh run list", "bg_run"))[0]?.text).toContain("github.mjs run list");
  await fake.fire("session_start", { reason: "new" });
  fake.setSettings("guard", { githubHint: false });
  expect(await ran("gh pr view 4")).toEqual([]);
  fake.setSettings("guard", { githubHint: true });
  fake.setSettings("skills", { enabled: ["git"] });
  expect(await ran("gh pr view 4")).toEqual([]);
});

test("the line is steered in as a hidden message of its own, and only for a command of the session itself", async () => {
  const { fake, ran } = await shell();
  const context = fake.api.context;
  // A sub-agent runs its hooks with a session of its own.
  fake.api.context = () => ({ ...context(), session: { ...context().session, id: () => "main" } });
  expect(await ran("gh pr view 4")).toEqual([]);
  fake.api.context = context;
  expect(await ran("gh pr view 4")).toEqual([
    { kind: "message", type: "github-hint", display: false, text: expect.stringContaining("github.mjs pr view"), options: { deliverAs: "steer" } },
  ]);
});

test("names that every object has and the values of flags stand for no gh command", () => {
  for (const line of ["gh constructor", "gh toString x", "gh __proto__", "gh hasOwnProperty", "gh pr constructor"])
    expect([line, ghCommand(line)?.skill ?? "none"]).toEqual([line, line.startsWith("gh pr") ? "pr" : "none"]);
  expect(ghCommand("sudo -u bob gh pr view 3")?.skill).toBe("pr view");
  expect(ghCommand("timeout -s KILL 30 gh run watch 7")?.skill).toBe("run wait");
  expect(ghCommand("nice -n 5 gh pr list")?.skill).toBe("pr list");
  expect(ghCommand("env -u HOME gh issue view 2")?.skill).toBe("issue view");
  expect(ghCommand("gh -R a/b pr view 3")).toEqual({ gh: "pr view", skill: "pr view", exact: true });
  expect(ghCommand("gh pr --repo a/b checks 3 --watch")?.skill).toBe("pr wait");
  expect(ghCommand("gh -R a/b auth token")).toBeUndefined();
  expect(ghCommand("sudo -u bob gh auth token")).toBeUndefined();
});
