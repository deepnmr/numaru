import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discoverAgents } from "../../src/delegate/agents.ts";
import { text } from "../support/fake-api.ts";
import { fixture } from "./support.ts";

test("project agents cannot escape through an intermediate .numaru link", () => {
  const project = fixture(), outside = fixture();
  try {
    const folder = join(outside.home, "agents");
    mkdirSync(folder);
    writeFileSync(join(folder, "outside.md"),
      "---\nname: outside\ndescription: External\ncategory: default\ntools: [read]\nreadOnly: true\n---\nOUTSIDE");
    symlinkSync(outside.home, join(project.home, ".numaru"), "dir");
    const result = discoverAgents(project.home, project.home, project.home, [project.home]);
    expect(result.agents.map((a) => a.name)).not.toContain("outside");
    expect(result.problems.some((p) => p.message.includes("outside"))).toBe(true);
  } finally {
    project.dispose();
    outside.dispose();
  }
});

test("project overrides user and bundled definitions; malformed definitions are diagnosed", () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  try {
    const user = join(fake.shared.agentDir(), "agents"),
      project = join(fake.home, ".numaru", "agents");
    for (const dir of [user, project]) mkdirSync(dir, { recursive: true });
    const definition = (description: string) =>
      `---\nname: worker\ndescription: ${description}\ncategory: default\ntools: [read, write, edit, bash, task]\nreadOnly: true\n---\nInstructions.`;
    writeFileSync(join(user, "worker.md"), definition("user"));
    expect(
      discoverAgents(fake.api.layer.dir, fake.shared.agentDir(), fake.home, [
        fake.home,
      ]).agents.find((agent) => agent.name === "worker")?.description,
    ).toBe("user");
    writeFileSync(join(project, "worker.md"), definition("project"));
    writeFileSync(join(project, "broken.md"), "invalid");
    const result = discoverAgents(
      fake.api.layer.dir,
      fake.shared.agentDir(),
      fake.home,
      [fake.home],
    );
    expect(
      result.agents.find((agent) => agent.name === "worker"),
    ).toMatchObject({
      description: "project",
      tools: ["read"],
      readOnly: true,
    });
    expect(result.agents.map((agent) => agent.name)).toEqual(
      expect.arrayContaining(["worker", "explore", "plan", "review"]),
    );
    expect(result.problems).toHaveLength(2);
  } finally {
    fake.dispose();
  }
});

test("the agent definition's body is passed to the child as its instructions", async () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  try {
    const project = join(fake.home, ".numaru", "agents");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, "marker.md"),
      "---\nname: marker\ndescription: Marks its answers\ncategory: default\ntools: [read]\nreadOnly: true\n---\nEnd every answer with MARK-B.",
    );
    const result = await fake.call("task", {
      tasks: [{ prompt: "hello", agent: "marker" }],
    });
    expect(result.isError).not.toBe(true);
    expect(fake.children.at(-1)?.options.instructions).toContain(
      "End every answer with MARK-B.",
    );
  } finally {
    fake.dispose();
  }
});

test("an unknown agent names the known ones; a definition left out for its format says why", async () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  try {
    const project = join(fake.home, ".numaru", "agents");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, "broken.md"),
      "---\nname: broken\ndescription: No tools line\n---\nBody.",
    );
    const missing = text(
      await fake.call("task", {
        tasks: [{ prompt: "hello", agent: "nobody" }],
      }),
    );
    expect(missing).toContain("Unknown agent: nobody. Known agents:");
    expect(missing).toContain("explore");
    const broken = text(
      await fake.call("task", {
        tasks: [{ prompt: "hello", agent: "broken" }],
      }),
    );
    expect(broken).toContain("Unknown agent: broken.");
    expect(broken).toContain("broken.md was not loaded:");
    expect(fake.children.length).toBe(0);
  } finally {
    fake.dispose();
  }
});
