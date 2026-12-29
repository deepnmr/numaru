import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, searchSessions } from "../../src/memory/commands.ts";
import { Journal } from "../../src/memory/journal.ts";
import { seeds } from "../../src/memory/prompts.ts";
import type { MemoryHealthService, ReflectionService } from "../../src/services.ts";
import { text } from "../support/fake-api.ts";
import { append, file, world } from "./support.ts";

let made: ReturnType<typeof world>;
afterEach(() => made?.fake.dispose());
/** Runs a command and returns what it told the person. */
const say = async (name: string, args = "") => {
  const from = made.fake.notes.length;
  await made.fake.run(name, args);
  return made.fake.notes.slice(from).map((note) => note.message).join("\n");
};

test("arguments keep quoted text together and tell options from words", () => {
  const { words, flags } = parseArgs(`Kim --ask "What now?" --all rest --x='a b'`, ["all"]);
  expect(words).toEqual(["Kim", "rest"]);
  expect([...flags]).toEqual([["ask", "What now?"], ["all", true], ["x", "a b"]]);
});

test("/init starts the memory once, /memory shows it, /remember hands text to the agent", async () => {
  made = world();
  expect(await say("memory")).toContain("no memory yet");
  await made.fake.run("init");
  expect(made.repo.exists()).toBe(true);
  expect(made.fake.sent.at(-1)!.text).toContain(made.repo.dir);
  expect(await say("init")).toContain("exists already");
  const shown = await say("memory");
  expect(shown).toContain("system/persona.md - Persona - who I am");
  expect(shown).toContain("- skills/memory-discipline/SKILL.md");
  await made.fake.run("remember", "tabs, not spaces");
  expect(made.fake.sent.at(-1)).toMatchObject({ kind: "user" });
  expect(made.fake.sent.at(-1)!.text).toEndWith("tabs, not spaces");
  expect(await say("memory", "nonsense")).toContain("Usage");
});

test("/memfs backs up before it starts over or restores, and asks first", async () => {
  made = world();
  const { fake, repo } = made;
  expect(await say("memfs", "status")).toContain("no memory yet");
  expect(await say("memfs", "init")).toContain("Created");
  await fake.call("memory", { op: "save", name: "kept-note", description: "Kept", body: "text" });
  expect(await say("memfs", "status")).toContain("state: clean");
  expect(await say("memfs", "tokens")).toMatch(/system\/ has about \d+ tokens/);
  expect(await say("memfs", "reset")).toBe("Nothing was changed.");
  fake.answers.confirm = true;
  expect(await say("memfs", "reset")).toContain("starts over");
  expect(repo.read("notes/kept-note.md")).toBeUndefined();
  const [backup] = readdirSync(repo.root).filter((name) => name.startsWith("backup-"));
  expect(await say("memfs", "restore backup-none")).toContain("No such backup");
  expect(await say("memfs", `restore ${backup}`)).toContain("The state before is in backup-");
  expect(repo.read("notes/kept-note.md")).toContain("text");
  expect((await fake.call("memory", { op: "save", name: "after-note", description: "After", body: "" })).isError).toBeUndefined();
  fake.hasUI = false;
  expect(await say("memfs", "reset")).toContain("--force");
  writeFileSync(join(repo.dir, "loose.md"), "x");
  expect(await say("memfs", "diff")).toContain("loose.md");
  expect(await say("memfs", "status")).toContain("1 uncommitted changes");
});

test("/memfs repair names skills and restores the commit check", async () => {
  made = world();
  const { repo } = made;
  repo.init(seeds());
  repo.write(() => new Map([["skills/deploy/SKILL.md", file("This skill should be used when deploying", "steps")]]), "skill");
  writeFileSync(join(repo.dir, ".git/hooks/pre-commit"), "broken");
  expect(await say("memfs", "repair")).toContain("Named: skills/deploy/SKILL.md");
  expect(repo.read("skills/deploy/SKILL.md")).toStartWith("---\nname: deploy\ndescription: ");
  expect(repo.run(["hash-object", ".git/hooks/pre-commit"]).stdout).not.toBe("");
  expect(execFileSync("sh", ["-n", join(repo.dir, ".git/hooks/pre-commit")]).toString()).toBe("");
});

test("a copy elsewhere is pushed to after every commit and its address is shown without credentials", async () => {
  made = world();
  const { fake, repo } = made;
  await fake.run("memfs", "init");
  const target = join(fake.home, "copy.git");
  execFileSync("git", ["init", "-q", "--bare", target]);
  expect(await say("memory-repository", "push")).toContain("No copy");
  expect(await say("memory-repository", `set ${target}`)).toContain("up to date");
  const head = () => execFileSync("git", ["-C", target, "rev-parse", "main"], { encoding: "utf8" }).trim();
  expect(head()).toBe(repo.head()!);
  await fake.call("memory", { op: "save", name: "next-note", description: "Next", body: "" });
  for (let i = 0; i < 100 && head() !== repo.head(); i++) await Bun.sleep(20);
  expect(head()).toBe(repo.head()!);
  repo.run(["config", "numaru.mirror", "https://me:hunter2secret@example.invalid/x.git"]);
  const status = await say("memory-repository", "status");
  expect(status).toContain("https://***@example.invalid/x.git");
  expect(status).not.toContain("hunter2secret");
  expect(await say("memory-repository", "unset")).toContain("No copy");
  expect(await say("memory-repository", "set ext::sh")).toContain("Usage");
});

test("/reflect and /dream take conversations, counts, a session file and a target", async () => {
  made = world({ work: () => ({}) });
  const { fake, repo, seen, turn, end } = made;
  const reflect = (args: string) => fake.shared.service<ReflectionService>("reflection").request(args);
  expect(reflect("")).toContain("nothing it has not seen");
  await turn("one");
  expect(reflect("--recent x")).toContain("whole number");
  expect(reflect("--what 1")).toContain("Unknown option");
  expect(reflect("--recent 2 the tests")).toBe("The reflection has started in the background (run-1).");
  expect(seen.jobs[0]!.task).toContain("the tests");
  expect(await say("dream", "--conversation session-1")).toContain("comes next");
  await end();
  // What waited starts by itself.
  expect(seen.jobs).toHaveLength(2);
  await end();
  expect(await say("dream")).toContain("no conversation left");
  expect(await say("dream", "--auto --recent 1")).toContain("only one");
  expect(await say("dream", "--to ../x.md")).toContain("inside the memory");
  const other = join(fake.home, "other.jsonl");
  writeFileSync(other, `${JSON.stringify({ type: "session", id: "s" })}\n${JSON.stringify({ type: "message", id: "a", parentId: null, message: { role: "user", content: "hi" } })}\n`);
  expect(await say("dream", "--from transcript:other.jsonl")).toContain("has started");
  const [taken] = readdirSync(join(repo.runtime, "transcripts")).filter((name) => name.startsWith("from-transcript-"));
  expect(new Journal(repo.runtime, taken!).rows().map((row) => row.text)).toEqual(["hi"]);
  fake.setSettings("memory", { reflection: { enabled: false } });
  expect(reflect("")).toContain("turned off");
  expect(await say("sleeptime")).toContain("reflection: off");
});

test("/people shows cards, relations and answers from evidence only", async () => {
  made = world();
  const { fake, repo } = made;
  await fake.run("memfs", "init");
  repo.write(
    () =>
      new Map([
        ["people/kim/card.md", '---\ndescription: Person - Kim\nkind: person\naliases: ["Jimin"]\n---\nATTRIBUTE: Runs the build\nRELATIONSHIP: reports to: Lee\n'],
        ["people/kim/observations.md", file("Observations - Kim", `## Explicit\n\n${Array.from({ length: 25 }, (_, i) => `- [2026-01-${String(i + 1).padStart(2, "0")}] Fact ${i + 1}`).join("\n")}\n`)],
      ]),
    "seed",
  );
  expect(await say("people")).toContain("kim  Kim (Jimin)\n  - reports to: Lee (no card)");
  const card = await say("people", "jimin");
  expect(card).toContain("Explicit (25)\n- [2026-01-25] Fact 25");
  expect(card).not.toContain("- [2026-01-05]");
  expect(await say("people", "jimin --all")).toContain("- [2026-01-01] Fact 1");
  expect(await say("people", "kin")).toContain("Nobody is called kin");
  fake.childScript = (options) => `asked with ${options.tools?.length} tools: ${JSON.parse(options.prompt).question}`;
  expect(await say("people", 'Kim --ask "What does she run?"')).toBe("asked with 0 tools: What does she run?");
  fake.setSettings("memory", { people: { enabled: false } });
  expect(await say("people")).toContain("turned off");
});

test("/search needs every word, takes phrases, and hides archived sessions and secrets", async () => {
  made = world();
  const dir = join(made.fake.shared.agentDir(), "sessions", "p");
  mkdirSync(dir, { recursive: true });
  const secret = ["gh", "p_", "a".repeat(36)].join("");
  const lines = (id: string, ...texts: string[]) =>
    [{ type: "session", id }, ...texts.map((content, i) => ({ type: "message", id: `${id}${i}`, timestamp: `2026-01-0${i + 1}`, message: { role: "user", content } }))].map((line) => JSON.stringify(line)).join("\n");
  writeFileSync(join(dir, "a.jsonl"), lines("a", "the build is slow", `slow build with ${secret}`));
  writeFileSync(join(dir, "b.jsonl"), lines("b", "slow build again"));
  writeFileSync(join(dir, "b.jsonl.archived"), "");
  expect(searchSessions(join(made.fake.shared.agentDir(), "sessions"), "slow build", false).map((hit) => hit.session)).toEqual(["a", "a"]);
  expect(await say("search", '"slow build"')).toStartWith("1 places");
  const all = await say("search", '"slow build" --include-hidden');
  expect(all).toStartWith("2 places");
  expect(all).not.toContain(secret);
  expect(await say("search", "absent")).toContain("Nothing found");
});

test("/search shows the place that matched after letters whose lower case is longer", () => {
  made = world();
  const dir = join(made.fake.shared.agentDir(), "sessions", "p");
  mkdirSync(dir, { recursive: true });
  const text = `${"İ".repeat(100)} the zebra ${"x".repeat(300)}`;
  writeFileSync(join(dir, "a.jsonl"), [{ type: "session", id: "a" }, { type: "message", id: "m", message: { role: "user", content: text } }].map((line) => JSON.stringify(line)).join("\n"));
  const [hit] = searchSessions(join(made.fake.shared.agentDir(), "sessions"), "zebra", false);
  expect(hit?.excerpt).toContain("the zebra");
  expect(hit?.excerpt).toStartWith(`...${"İ".repeat(55)} the zebra`);
});

test("/facts shows failures and runs stopped batches again", async () => {
  made = world({ facts: () => ({ code: 1, timedOut: false, stderr: "Error: boom", blocked: false }) });
  const { fake, seen, turn } = made;
  fake.setSettings("memory", { facts: { debounceSettles: 1 } });
  expect(await say("facts")).toContain("waiting: 0");
  await turn("one");
  expect(await say("facts")).toContain("(child_exit) Error: boom");
  expect(await say("facts", "retry --conversation nobody")).toContain("nothing was changed");
  expect(await say("facts", "retry")).toContain("1 batch runs again");
  await Bun.sleep(5);
  expect(seen.facts).toHaveLength(2);
  const checks = fake.shared.service<MemoryHealthService>("memoryHealth").checks();
  expect(checks.find((check) => check.name === "memory-facts")).toMatchObject({ status: "WARN" });
  expect(checks.find((check) => check.name === "memory-runtime")?.message).toMatch(/^runtime\/ holds .+ \(0% of 2\.0 GiB\)/);
});

test("/memory unlock removes only an old lock nobody uses, after asking", async () => {
  made = world();
  const { fake, repo } = made;
  await fake.run("memfs", "init");
  expect(await say("memory", "unlock")).toContain("No git lock");
  const lock = join(repo.dir, ".git", "index.lock");
  writeFileSync(lock, "");
  expect(await say("memory", "unlock --force")).toContain("younger than a minute");
  execFileSync("touch", ["-t", "202001010000", lock]);
  expect(await say("memory", "unlock")).toContain("Kept");
  fake.answers.confirm = true;
  expect(await say("memory", "unlock")).toBe("Removed index.lock.");
  expect(existsSync(lock)).toBe(false);
  // While the question stands, another git takes the lock.
  writeFileSync(lock, "");
  execFileSync("touch", ["-t", "202001010000", lock]);
  Object.defineProperty(fake.answers, "confirm", {
    configurable: true,
    get: () => (rmSync(lock), writeFileSync(lock, "new"), true),
  });
  expect(await say("memory", "unlock")).toContain("Kept index.lock");
  expect(readFileSync(lock, "utf8")).toBe("new");
});

test("the prompt stays the same for the session; changes by others come as a hidden message", async () => {
  made = world();
  const { fake, repo, turn } = made;
  await fake.call("memory", { op: "save", name: "first-note", description: "First", body: "" });
  const ask = async () => {
    const results = await fake.fire("before_agent_start", { prompt: "zzz", systemPrompt: "BASE" });
    return { prompt: results.findLast((item) => item?.systemPrompt)!.systemPrompt!, notice: results.findLast((item) => item?.message)?.message?.content };
  };
  const { prompt, notice } = await ask();
  expect(prompt).toContain("first-note - First");
  expect(notice).toBeUndefined();
  await fake.call("memory", { op: "save", name: "own-note", description: "Own", body: "" });
  repo.write(() => new Map([["reference/new.md", file("New", "x")], ["system/persona.md", file("Persona", "changed")]]), "dream", { "Numaru-Writer": "dream" });
  const second = await ask();
  expect(second.prompt).toBe(prompt);
  expect(second.notice).toContain("added reference/new.md; updated system/persona.md");
  expect(second.notice).not.toContain("own-note");
  expect(second.notice).not.toContain("boundaries");
  expect(second.notice).toContain("changed who you are");
  expect(fake.notes.at(-1)!.message).toStartWith("● Remembered about myself");
  expect((await ask()).notice).toBeUndefined();
  // A resumed session shows the same as before; a compaction or /recompile brings the present state.
  await fake.fire("session_start", { reason: "resume" });
  expect((await ask()).prompt).toBe(prompt);
  await fake.run("recompile");
  expect((await ask()).prompt).toContain("own-note - Own");
  append(fake, { type: "message", id: "x1", parentId: null, message: { role: "user", content: "old" } });
  append(fake, { type: "compaction", id: "x2", parentId: "x1" });
  await fake.fire("session_compact", {});
  expect((await ask()).notice).toContain("1 earlier messages");
  for (let i = 0; i < 10; i++) await turn("more");
  expect((await ask()).notice).toContain("10 requests since you last saved");
  await fake.call("memory", { op: "create", file_path: "notes/deep/x.md", description: "X", reason: "keep" });
  expect((await ask()).notice ?? "").not.toContain("since you last saved");
});

test("a large system folder is reported in the prompt and starts a dream", async () => {
  made = world({ work: () => ({}) });
  const { fake, repo, seen, turn } = made;
  repo.init(seeds());
  fake.setSettings("memory", { compileWarnTokens: 500 });
  expect(await fake.systemPrompt()).toMatch(/system\/ holds about \d+ of 500 tokens/);
  await turn("one");
  expect(seen.jobs).toHaveLength(1);
  expect(seen.jobs[0]!.env.SYSTEM_TOKEN_TARGET).toBe("400");
});

test("the tool edits files with a reason, says when the self changed, and closes other memories", async () => {
  made = world();
  const { fake, repo } = made;
  const call = async (args: Record<string, unknown>) => text(await fake.call("memory", args));
  expect(await call({ op: "create", file_path: "reference/x.md", description: "X" })).toBe("reason is missing.");
  expect(repo.exists()).toBe(false);
  expect(await call({ op: "create", file_path: "reference/x.md", description: "X", file_text: "lunar", reason: "why" })).toMatch(/^Committed [0-9a-f]{7}: reference\/x\.md\.$/);
  expect(repo.log("HEAD", ["-1"])[0]).toMatchObject({ subject: "why", trailers: { "Numaru-Writer": "memory-tool", "Numaru-Session": "session-1" } });
  expect(await call({ op: "insert", file_path: "system/persona.md", insert_line: 1, insert_text: "Calm.", reason: "why" })).toContain("Tell the user");
  const again = await fake.call("memory", { op: "insert", file_path: "system/persona.md", insert_line: 3, insert_text: "Calm.", reason: "why" });
  expect([text(again), again.isError]).toEqual(["system/persona.md holds these lines already; nothing was committed.", undefined]);
  expect(await call({ op: "read", name: "reference/x" })).toContain("lunar");
  expect(await call({ op: "search", query: "lunar" })).toContain('"name":"reference/x"');
  const other = join(fake.shared.configRoot(), "memory", "agents", "other", "repo", "system", "human.md");
  const blocked = await fake.fire("tool_call", { toolName: "read", toolCallId: "1", input: { path: other } });
  expect(blocked.some((result) => result?.block)).toBe(true);
  const own = await fake.fire("tool_call", { toolName: "read", toolCallId: "1", input: { path: join(repo.dir, "reference/x.md") } });
  expect(own.some((result) => result?.block)).toBe(false);
  expect(await fake.fire("resources_discover", { cwd: fake.home, reason: "startup" })).toContainEqual({ skillPaths: [join(repo.dir, "skills")] });
});

test("notes of earlier versions are taken over once, and again when they changed there", async () => {
  made = world();
  const { fake, repo } = made;
  const dir = join(fake.shared.configRoot(), "memory", "projects", repo.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (body: string, at: string) => writeFileSync(join(dir, "old-note.md"), `---\nname: "old-note"\ndescription: "Old: one"\nupdatedAt: "${at}"\n---\n${body}`);
  put("first", "2026-01-01T00:00:00.000Z");
  writeFileSync(join(dir, "key-note.md"), `---\nname: "key-note"\ndescription: "K"\nupdatedAt: "2026-01-01T00:00:00.000Z"\n---\n${["gh", "p_", "a".repeat(36)].join("")}`);
  await fake.fire("session_start", { reason: "startup" });
  const read = async () => text(await fake.call("memory", { op: "read", name: "old-note" }));
  expect(await read()).toContain('"updatedAt":"2026-01-01T00:00:00.000Z"');
  expect(fake.notes.map((note) => note.message).join()).toContain("key-note.md: it holds something that looks like a secret");
  expect(existsSync(join(dir, "old-note.md"))).toBe(true);
  const { createMemory } = await import("../../src/memory/service.ts");
  const again = () => createMemory(fake.shared.configRoot(), () => fake.home).read("old-note")?.body;
  await fake.call("memory", { op: "save", name: "old-note", description: "New", body: "newer" });
  expect(again()).toBe("newer");
  put("second", "2026-02-01T00:00:00.000Z");
  expect(again()).toBe("second");
});
