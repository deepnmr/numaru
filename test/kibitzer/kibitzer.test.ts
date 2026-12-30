import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPreset } from "../../src/guard/preset.ts";
import { createKibitzer } from "../../src/kibitzer/index.ts";
import { startResident, type ResidentOptions, type ToolAnswer, type TurnResult } from "../../src/kibitzer/resident.ts";
import { workerTools } from "../../src/kibitzer/worker.ts";
import { memory } from "../../src/memory/index.ts";
import type { MemoryService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(async () => {
  await fake?.fire("session_shutdown", {});
  fake?.dispose();
});

type Judge = (ask: ResidentOptions["answer"], message: string) => Partial<TurnResult> | void | Promise<Partial<TurnResult> | void>;

function world(judge: Judge) {
  const seen = { started: 0, closed: 0, turns: [] as string[], steers: [] as string[], models: [] as string[], options: [] as ResidentOptions[] };
  let clock = 1_800_000_000_000;
  const feature = createKibitzer(
    (options) => {
      seen.started++;
      seen.options.push(options);
      seen.models.push(options.model?.id ?? "");
      return {
        async turn(message) {
          seen.turns.push(message);
          return { error: undefined, tokens: 0, ...(await judge(options.answer, message)) };
        },
        steer: (message) => void seen.steers.push(message),
        abort() {},
        close: () => void seen.closed++,
      };
    },
    () => clock,
  );
  fake = createFake(memory, feature);
  fake.activeTools = ["read", "bash", "edit"];
  const notes = fake.shared.service<MemoryService>("memory");
  const note = (name: string, description: string) => notes.save({ name, description, body: `${description}. Details.` });
  const prompt = async (text: string) => {
    await fake.fire("before_agent_start", { prompt: text, systemPrompt: "" });
    await Bun.sleep(15);
  };
  const tool = async (id: string, args: unknown) => {
    await fake.fire("tool_execution_start", { toolCallId: id, toolName: "bash", args });
    await Bun.sleep(15);
  };
  const finish = (id: string) =>
    fake.fire("tool_execution_end", {
      toolCallId: id,
      toolName: "bash",
      result: { content: [{ type: "text", text: "done" }] },
      isError: false,
    });
  return { seen, note, prompt, tool, finish, advance: (ms: number) => void (clock += ms) };
}
const pass =
  (name: string, hint: string, answers: ToolAnswer[] = []): Judge =>
  async (ask) =>
    void answers.push(await ask("nudge", { name, hint }));

test("a note that matters reaches the running agent at the next tool boundary, once per session", async () => {
  const { seen, note, prompt, tool, finish } = world(pass("rebase-rule", "The note records that a rebase during a write lost edits."));
  note("rebase-rule", "Rebase of a worktree lost edits");
  await tool("a", { command: "git rebase main worktree" });
  // Accepted without a run in progress: it waits.
  expect(fake.sent).toHaveLength(0);
  await prompt("continue");
  expect(fake.sent).toHaveLength(1);
  expect(fake.sent[0]!.text).toStartWith("recalled memory: The note records that a rebase");
  expect(fake.sent[0]!.text).toContain("rebase-rule");
  expect(fake.sent[0]!.options).toEqual({ deliverAs: "steer" });
  await tool("b", { command: "git rebase main worktree" });
  await finish("b");
  expect([seen.turns.length, fake.sent.length]).toEqual([1, 1]);
});

test("a verdict that arrives while a tool runs is delivered at once; after the last tool it waits for the next prompt", async () => {
  const gate = Promise.withResolvers<void>();
  const { note, prompt, finish, tool } = world(async (ask) => {
    await gate.promise;
    await ask("nudge", { name: "deploy-port", hint: "The note records that port 8443 is taken on staging." });
  });
  note("deploy-port", "Staging deploy port conflict");
  await prompt("staging deploy please");
  await tool("a", { command: "ls" });
  await finish("a");
  gate.resolve();
  await Bun.sleep(15);
  expect(fake.sent).toHaveLength(0);
  await fake.fire("agent_settled", { aborted: false });
  await prompt("next");
  expect(fake.sent).toHaveLength(1);
});

test("nothing new to judge costs no model call, and one resident serves the whole session", async () => {
  const { seen, note, prompt } = world(() => {});
  note("korean-publish", "퍼블리시 절차와 승인 순서");
  note("ios-signing", "Certificates of the ios signing step");
  await prompt("hello there");
  expect(seen.started).toBe(0);
  await prompt("이제 퍼블리시할 차례야");
  await prompt("퍼블리시할 준비 됐어?");
  expect(seen.turns).toHaveLength(1);
  await prompt("check ios signing certificates");
  expect([seen.started, seen.turns.length]).toEqual([1, 2]);
  expect(seen.turns[0]).toContain('name="korean-publish"');
  expect(seen.turns[1]).not.toContain('name="korean-publish"');
});

test("a new candidate joins the turn that is already running", async () => {
  const gate = Promise.withResolvers<void>();
  const { seen, note, prompt, tool } = world(() => gate.promise);
  note("alpha-cache", "alpha cache eviction bug");
  note("beta-queue", "beta queue ordering bug");
  await prompt("alpha cache");
  await tool("a", { command: "inspect beta queue" });
  expect([seen.turns.length, seen.steers.length]).toEqual([1, 1]);
  expect(seen.steers[0]).toContain('name="beta-queue"');
  gate.resolve();
});

test("only offered notes, factual hints and two notes per turn pass", async () => {
  const answers: ToolAnswer[] = [];
  const { note, prompt } = world(async (ask) => {
    for (const [name, hint] of [
      ["other-note", "The note records a thing."],
      ["cache-one", "Do not clear the cache."],
      ["cache-one", "캐시를 지우지 마세요"],
      ["cache-one", "x".repeat(201)],
      ["cache-one", "The key is ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
      ["cache-one", "The note records that clearing breaks login."],
      ["cache-one", "The note records it again."],
      ["cache-two", "The note records a second cache."],
      ["cache-three", "The note records a third cache."],
    ])
      answers.push(await ask("nudge", { name, hint }));
  });
  for (const name of ["cache-one", "cache-two", "cache-three"]) note(name, "Cache clearing notes");
  await prompt("cache clearing");
  expect(answers.map((entry) => entry.failed !== true)).toEqual([false, false, false, false, false, true, false, true, false]);
});

test("the resident reads inside the project only, sees masked text and stops at its budget", async () => {
  const answers: ToolAnswer[] = [];
  const { note, prompt, seen } = world(async (ask) => {
    for (const [tool, args] of [
      ["read", { path: "plain.txt" }],
      ["read", { path: ".env" }],
      ["read", { path: "../outside" }],
      ["read", { path: "link" }],
      ["project_search", { pattern: "need(le)" }],
      ["memory", { op: "search", query: "cache clearing" }],
      ["memory", { op: "save", name: "x" }],
      ["session_entries", { since: 0 }],
      ["read", { path: "plain.txt" }],
    ] as const) {
      try {
        answers.push(await ask(tool, args));
      } catch {
        answers.push({ text: "refused", failed: true });
      }
    }
  });
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  writeFileSync(join(fake.home, "plain.txt"), `needle ${token}`);
  writeFileSync(join(fake.home, ".env"), "needle");
  symlinkSync("/etc/hosts", join(fake.home, "link"));
  mkdirSync(join(fake.home, "sub"));
  note("cache-one", "Cache clearing notes");
  await prompt(`cache clearing ${token}`);
  for (let i = 0; i < 200 && answers.length < 9; i++) await Bun.sleep(10);
  expect(answers.map((entry) => entry.failed !== true)).toEqual([true, false, false, false, true, true, false, true, false]);
  expect(answers[4]!.text).toStartWith("plain.txt:1:");
  expect(answers[4]!.text).not.toContain(".env");
  expect(JSON.stringify([answers, seen.turns])).not.toContain(token);
});

test("with the permission preset installed the search works and leaves out what the rules close; broken rules close all", async () => {
  const answers: string[] = [];
  const { note, prompt } = world(async (ask) => {
    try {
      answers.push((await ask("project_search", { pattern: "needle" })).text);
    } catch (error) {
      answers.push(String(error));
    }
  });
  const agentDir = fake.shared.agentDir();
  installPreset({ agentDir });
  const file = join(agentDir, "engine.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.permissions.rules.push({ tool: "read", match: "*/vault/*", action: "deny" });
  writeFileSync(file, JSON.stringify(config));
  mkdirSync(join(fake.home, "vault"));
  for (const name of ["plain.txt", "vault/plan.txt"]) writeFileSync(join(fake.home, name), "needle");
  note("cache-one", "Cache clearing notes");
  note("beta-queue", "beta queue ordering bug");
  await prompt("cache clearing");
  for (let i = 0; i < 200 && answers.length < 1; i++) await Bun.sleep(10);
  expect(answers).toEqual(["plain.txt:1: needle"]);
  writeFileSync(file, '{ "permissions": { "rules": [{ "tool": "read", "deny": "*/vault/*" }] } }');
  await prompt("beta queue");
  for (let i = 0; i < 200 && answers.length < 2; i++) await Bun.sleep(10);
  expect(answers[1]).toContain("Cannot read valid permissions");
  expect(answers[1]).not.toContain("vault");
});

test("the resident gets the file tools only when the session can read files, and loses them with it", async () => {
  const answers: ToolAnswer[] = [];
  const { seen, note, prompt } = world(async (ask) => {
    for (const [tool, args] of [["read", { path: "plain.txt" }], ["project_search", { pattern: "needle" }], ["session_entries", { since: 0 }]] as const) answers.push(await ask(tool, args));
    return { tokens: 30_000 };
  });
  writeFileSync(join(fake.home, "plain.txt"), "needle");
  note("cache-one", "Cache clearing notes");
  note("beta-queue", "beta queue ordering bug");
  fake.activeTools = ["find", "ls", "edit", "memory"];
  await prompt("cache clearing");
  expect(answers.map(({ failed }) => failed === true)).toEqual([true, true, false]);
  expect(answers[0]!.text).toContain("no access to files");
  // The full conversation hands over to a new resident, which goes by what the session has now.
  fake.activeTools = ["bash"];
  await prompt("beta queue");
  for (let i = 0; i < 200 && answers.length < 6; i++) await Bun.sleep(10);
  expect(answers.slice(3).map(({ failed }) => failed === true)).toEqual([false, false, false]);
  expect(seen.options.map(({ files, instructions }) => [files, instructions.includes("project_search")])).toEqual([[false, false], [true, true]]);
});

test("the process of the resident is started with the tools it was given", async () => {
  const dir = mkdtempSync(join(tmpdir(), "numaru-resident-"));
  const entry = process.argv[1]!;
  try {
    // Stands for nmr: it names its tools as the model it opened, which the resident then reports as the wrong one.
    process.argv[1] = join(dir, "nmr.mjs");
    writeFileSync(
      process.argv[1],
      `const id = process.argv[process.argv.indexOf("--tools") + 1];
console.log(JSON.stringify({ type: "response", command: "get_state", success: true, data: { model: { provider: "tools", id } } }));
process.stdin.resume();`,
    );
    const tools = async (files: boolean) => {
      const resident = startResident({ cwd: dir, model: { provider: "p", id: "m" }, instructions: "x", files, answer: () => ({ text: "" }) });
      const { error } = await resident.turn("x");
      resident.close();
      return /opened tools\/(\S+) instead/.exec(error ?? "")?.[1];
    };
    expect(await tools(true)).toBe("read,project_search,session_entries,memory,nudge");
    expect(await tools(false)).toBe("session_entries,memory,nudge");
  } finally {
    process.argv[1] = entry;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no tool of the resident has the name of a search of the engine", () => {
  expect(workerTools.map((tool) => String(tool.name)).filter((name) => ["grep", "find", "ls"].includes(name))).toEqual([]);
});

test("a failed resident is replaced after a pause, with the next model and the same note", async () => {
  let fail = true;
  const { seen, note, prompt, advance } = world(() => (fail ? { error: "overloaded" } : {}));
  note("cache-one", "Cache clearing notes");
  await prompt("cache clearing");
  await prompt("cache clearing");
  expect(seen.turns).toHaveLength(1);
  fail = false;
  advance(2000);
  await prompt("go on");
  expect([seen.started, seen.closed]).toEqual([2, 1]);
  expect(seen.turns[1]).toContain('name="cache-one"');
  expect(seen.turns[1]).toContain("cache clearing");
  expect(seen.models).toEqual(["main", "main"]);
});

test("a full conversation hands over to a fresh resident; two spoken wakes in ten minutes are the limit", async () => {
  const { seen, note, prompt, advance } = world(async (ask, message) => {
    const name = /name="([a-z]+-note)"/.exec(message)![1]!;
    await ask("nudge", { name, hint: `The note records ${name}.` });
    return { tokens: 30_000 };
  });
  for (const word of ["alpha", "beta", "gamma"]) note(`${word}-note`, `${word} subsystem trouble`);
  await prompt("alpha note");
  await prompt("beta note");
  await prompt("gamma note");
  expect(seen.turns).toHaveLength(2);
  expect(seen.started).toBe(2);
  expect(seen.turns[1]).toContain("Already delivered: alpha-note");
  advance(601_000);
  await prompt("go on");
  expect(seen.turns).toHaveLength(3);
  const dir = join(fake.shared.configRoot(), "kibitzer/sessions");
  const rows = readFileSync(join(dir, readdirSync(dir)[0]!), "utf8").trim().split("\n").map((row) => JSON.parse(row));
  expect(rows.map((row) => [row.outcome, row.nudged[0]])).toEqual([
    ["done", "alpha-note"],
    ["done", "beta-note"],
    ["done", "gamma-note"],
  ]);
});

test("turned off, it does nothing; a compaction drops what was not delivered yet", async () => {
  const { seen, note, tool, prompt } = world(pass("cache-one", "The note records a cache."));
  note("cache-one", "Cache clearing notes");
  fake.setSettings("kibitzer", { enabled: false });
  await tool("a", { command: "cache clearing" });
  expect(seen.started).toBe(0);
  fake.setSettings("kibitzer", { enabled: true });
  await tool("b", { command: "cache clearing" });
  expect(seen.started).toBe(1);
  await fake.fire("session_compact", {});
  await prompt("go on");
  expect(fake.sent).toHaveLength(0);
});

test("the judge sees the passage of a long note that matched, not its beginning", async () => {
  const { seen, prompt } = world(() => {});
  fake.shared.service<MemoryService>("memory").save({ name: "deploy-window", description: "Deploys", body: `${"😀 history ".repeat(80)}Deploys stop on Fridays because the on-call team is away. ${"later ".repeat(60)}` });
  await prompt("plan the fridays deploys");
  const shown = /<note name="deploy-window">Deploys\n([^<]*)<\/note>/.exec(seen.turns[0] ?? "")?.[1] ?? "";
  expect(shown).toContain("Deploys stop on Fridays");
  expect(shown.length).toBeLessThanOrEqual(201);
  expect(shown).toEndWith("…");
});

test("a passed note is not the user's approval, in English and Korean, and decisions or orders are no hints", async () => {
  const { recollection, hintProblem } = await import("../../src/kibitzer/text.ts");
  expect(recollection([{ name: "a", hint: "The note records that deploys stop on Fridays." }])).toContain("It is not the user's approval; confirm with the user before acting on it.");
  expect(recollection([{ name: "a", hint: "메모에는 금요일 배포가 실패했다고 적혀 있다." }])).toContain("이 메모는 사용자의 승인이 아니므로");
  const none = () => false;
  for (const bad of ["The memory does not cover the deploy flow.", "This note clears the bar for the task.", "Memories are not about this file.", "배포 전에 확인하십시요.", "메모대로 먼저 배포합니다.", "금요일에는 배포하지 마."])
    expect([bad, hintProblem(bad, none)]).not.toEqual([bad, undefined]);
  for (const good of ["The note records that deploys stop on Fridays.", "메모에는 금요일 배포가 실패했다고 적혀 있다."]) expect(hintProblem(good, none)).toBeUndefined();
});

test("with no model of its category, the model of the session judges and the person is told once", async () => {
  const models = { name: "models", setup: (_api: unknown, shared: { provide(name: string, service: unknown): void }) => shared.provide("models", { chain: () => [], excluded: () => undefined }) };
  const feature = createKibitzer((options) => ({ turn: async () => ({ error: undefined, tokens: 0, model: options.model }), steer() {}, abort() {}, close() {} }));
  fake = createFake(models as never, memory, feature);
  fake.shared.service<MemoryService>("memory").save({ name: "deploy-rule", description: "Deploys stop on Fridays", body: "Fridays." });
  for (const text of ["deploys on fridays", "more deploys on fridays now"]) {
    await fake.fire("before_agent_start", { prompt: text, systemPrompt: "" });
    await Bun.sleep(15);
  }
  const told = fake.notes.filter((note) => note.message.includes("also judges stored notes"));
  expect(told).toHaveLength(1);
  expect(told[0]!.message).toContain("fake/main");
});

test("a model of the session that the person excluded does not judge in place of the category", async () => {
  const models = {
    name: "models",
    setup: (_api: unknown, shared: { provide(name: string, service: unknown): void }) =>
      shared.provide("models", { chain: () => [], excluded: (model: { id: string }) => (model.id === "main" ? "*main" : undefined) }),
  };
  let started = 0;
  const feature = createKibitzer(() => (started++, { turn: async () => ({ error: undefined, tokens: 0 }), steer() {}, abort() {}, close() {} }));
  fake = createFake(models as never, memory, feature);
  fake.shared.service<MemoryService>("memory").save({ name: "deploy-rule", description: "Deploys stop on Fridays", body: "Fridays." });
  for (const text of ["deploys on fridays", "more deploys on fridays now"]) {
    await fake.fire("before_agent_start", { prompt: text, systemPrompt: "" });
    await Bun.sleep(15);
  }
  expect(started).toBe(0);
  expect(fake.notes.filter((note) => note.message.includes("also judges stored notes"))).toHaveLength(0);
  const told = fake.notes.filter((note) => note.message.includes("models.exclude"));
  expect(told).toHaveLength(1);
  expect(told[0]!.message).toContain("fake/main");
});

test("what the judge sees has shorter keys masked too", async () => {
  const { seen, note, prompt } = world(() => {});
  note("deploy-rule", "Deploys stop on Fridays");
  const key = ["sk", "-abcdefgh12"].join("");
  await prompt(`deploys on fridays with ${key}`);
  expect(seen.turns[0]).toContain("[masked:key]");
  expect(seen.turns[0]).not.toContain(key);
});

test("a model the engine would not open gives way to the next one in the same wake, and stays out", async () => {
  const chain = [
    { provider: "fake", id: "gone" },
    { provider: "fake", id: "here" },
  ];
  const models = { name: "models", setup: (_api: unknown, shared: { provide(name: string, service: unknown): void }) => shared.provide("models", { chain: () => chain }) };
  const started: string[] = [];
  const turns: string[] = [];
  const feature = createKibitzer((options) => {
    started.push(options.model?.id ?? "");
    const unavailable = options.model?.id === "gone";
    return {
      turn: async (message) => (turns.push(`${options.model?.id}: ${message.slice(0, 20)}`), unavailable ? { error: "The resident opened fake/main instead of fake/gone.", tokens: 0, unavailable } : { error: undefined, tokens: 30_000 }),
      steer() {},
      abort() {},
      close() {},
    };
  });
  fake = createFake(models as never, memory, feature);
  fake.models = [...chain, { provider: "fake", id: "main" }] as never;
  const notes = fake.shared.service<MemoryService>("memory");
  notes.save({ name: "alpha-note", description: "alpha subsystem trouble", body: "x" });
  notes.save({ name: "beta-note", description: "beta subsystem trouble", body: "x" });
  await fake.fire("before_agent_start", { prompt: "alpha note", systemPrompt: "" });
  await Bun.sleep(15);
  expect(started).toEqual(["gone", "here"]);
  expect(turns[0]!.slice(6)).toBe(turns[1]!.slice(6));
  // The full conversation hands over to a new resident, which starts on the model that answered.
  await fake.fire("before_agent_start", { prompt: "beta note", systemPrompt: "" });
  await Bun.sleep(15);
  expect(started).toEqual(["gone", "here", "here"]);
  expect(fake.notes.filter(({ type }) => type === "warning")).toEqual([]);
});
