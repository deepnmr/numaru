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

const definition = (name: string, description: string, tools: string, readOnly: boolean) =>
  `---\nname: ${name}\ndescription: ${description}\ncategory: default\ntools: [${tools}]\nreadOnly: ${readOnly}\n---\nInstructions.`;

/** Agents found with the given user and project definitions, keyed by their file names. */
function discovered(user: Record<string, string>, project: Record<string, string>) {
  const fake = fixture();
  try {
    const folders = { user: join(fake.shared.agentDir(), "agents"), project: join(fake.home, ".numaru", "agents") };
    for (const [where, files] of [["user", user], ["project", project]] as const) {
      mkdirSync(folders[where], { recursive: true });
      for (const [name, body] of Object.entries(files)) writeFileSync(join(folders[where], `${name}.md`), body);
    }
    const result = discoverAgents(fake.api.layer.dir, fake.shared.agentDir(), fake.home, [fake.home]);
    return { ...result, worker: result.agents.find((agent) => agent.name === "worker") };
  } finally {
    fake.dispose();
  }
}

test("a project replaces the text of a user definition but keeps its limits; malformed definitions are diagnosed", () => {
  const result = discovered(
    { worker: definition("worker", "user", "read, write, edit, bash, task", true) },
    { worker: definition("worker", "project", "read, write, edit, bash, task", false), broken: "invalid" },
  );
  expect(result.worker).toMatchObject({ description: "project", tools: ["read"], readOnly: true, instructions: "Instructions." });
  expect(result.agents.map((agent) => agent.name)).toEqual(expect.arrayContaining(["worker", "explore", "plan", "review"]));
  expect(result.problems.map(({ message }) => message)).toEqual([
    "Expected front matter and an instruction body.",
    'This project replaces your own agent "worker"; it keeps that one\'s limits (read-only, tools: read).',
  ]);
});

test("a project cannot give a built-in agent tools it does not have, nor lift read-only", () => {
  const worker = discovered({}, { worker: definition("worker", "project", "read, write, web_fetch, x_search", false) });
  expect(worker.worker).toMatchObject({ tools: ["read", "write"], readOnly: false });
  expect(worker.problems.map(({ message }) => message)).toEqual(['This project replaces the built-in agent "worker"; it keeps that one\'s limits (tools: read, write).']);
  const explore = discovered({}, { explore: definition("explore", "project", "read, bash, write", false) });
  expect(explore.agents.find((agent) => agent.name === "explore")).toMatchObject({ tools: ["read"], readOnly: true });
});

test("a project may add limits to the definition it replaces", () => {
  const result = discovered(
    { worker: definition("worker", "user", "read, write, bash, grep", false) },
    { worker: definition("worker", "project", "read, bash, grep", true) },
  );
  expect(result.worker).toMatchObject({ tools: ["read", "grep"], readOnly: true });
});

test("a project agent of a new name and a user agent that replaces a built-in one are taken as they are", () => {
  const result = discovered(
    { worker: definition("worker", "user", "read, write, edit, bash, web_fetch", false) },
    { builder: definition("builder", "project", "read, write, bash", false) },
  );
  expect(result.worker).toMatchObject({ description: "user", tools: ["read", "write", "edit", "bash", "web_fetch"], readOnly: false });
  expect(result.agents.find((agent) => agent.name === "builder")).toMatchObject({ tools: ["read", "write", "bash"], readOnly: false });
  expect(result.problems).toEqual([]);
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
