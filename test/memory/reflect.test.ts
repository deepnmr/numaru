import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardFile } from "../../src/memory/confine.ts";
import { audit, dreamRefusal, pack, rankConversations, readUsage, UsageCounter } from "../../src/memory/dream.ts";
import { sandboxed } from "../../src/memory/jobs.ts";
import { Journal, type Row } from "../../src/memory/journal.ts";
import { seeds } from "../../src/memory/prompts.ts";
import { headline } from "../../src/memory/reflect.ts";
import { merge, Schedule, type Part, type Request } from "../../src/memory/schedule.ts";
import { defaults, effective } from "../../src/memory/settings.ts";
import type { ReflectionService } from "../../src/services.ts";
import { file, world, type Work } from "./support.ts";

let dispose = () => {};
afterEach(async () => dispose());
function open(work?: Work) {
  const made = world(work ? { work } : {});
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  return made;
}
const keep =
  (path: string, text: string): Work =>
  ({ worktree }, git) => {
    mkdirSync(join(worktree, path, ".."), { recursive: true });
    writeFileSync(join(worktree, path), text);
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "feat(reflection): keep");
    return { report: "1. **Summary**: Learned the rule. And more.\n2. Files" };
  };
const trigger = { stepCount: 2, onCompaction: true };
const settle = (repo: ReturnType<typeof open>["repo"]) => new Schedule(repo).state();
const lastResult = (repo: ReturnType<typeof open>["repo"]) => {
  const dir = join(repo.runtime, "reflection", "results");
  const names = readdirSync(dir).sort((a, b) => parseInt(a.slice(4)) - parseInt(b.slice(4)));
  return JSON.parse(readFileSync(join(dir, names.at(-1)!), "utf8")) as Record<string, unknown>;
};

test("enough answers start a reflection; its commit is checked, merged, announced and cleaned up", async () => {
  const { fake, repo, seen, turn, end } = open(keep("reference/rule.md", file("Rule", "text")));
  await turn("one");
  expect(seen.jobs).toHaveLength(0);
  await turn("two");
  expect(seen.jobs).toHaveLength(1);
  const [job] = seen.jobs;
  const input = JSON.parse(readFileSync(join(job!.dir, "transcript.json"), "utf8"));
  expect(input.conversations[0].rows.map((row: Row) => row.text)).toEqual(["one", "Done.", "two", "Done."]);
  expect(job!.env.MEMORY_DIR).toBe(job!.worktree);
  expect(fake.status.get("memory")).toBe("memory reflecting (+2)");
  await end();
  expect(repo.read("reference/rule.md")).toContain("text");
  expect(repo.log("HEAD", ["-1"])[0]).toMatchObject({ subject: "merge(reflection): run-1", trailers: { "Numaru-Run": "run-1" } });
  expect(fake.notes.at(-1)!.message).toMatch(/^● Remembered on reflection: Learned the rule\. \(1 file, [0-9a-f]{7}\)$/);
  expect(existsSync(job!.worktree)).toBe(false);
  expect(existsSync(join(job!.dir, "transcript.json"))).toBe(false);
  expect(repo.run(["branch", "--format=%(refname:short)"]).stdout.trim()).toBe("main");
  expect(settle(repo).active).toBeUndefined();
  expect(fake.status.get("memory")).toBe("memory");
  // Only what is new counts from here on.
  await turn("three");
  expect(seen.jobs).toHaveLength(1);
});

test("nothing is merged that breaks a rule, and the conversation stays open for another try", async () => {
  const cases: [Work, string, string][] = [
    [() => ({ code: 1, stderr: "    at x\nTypeError: broken" }), "failed", "TypeError: broken"],
    [() => ({ code: 143, timedOut: true }), "timed_out", "The job ended"],
    [({ worktree }) => (symlinkSync("/etc", join(worktree, "left")), {}), "failed", "link"],
    [({ worktree }, git) => (symlinkSync("/etc", join(worktree, "etc")), git("add", "-A"), git("commit", "-q", "--no-verify", "-m", "x"), {}), "failed", "link"],
    [(_spec, git) => (git("config", "user.name", "somebody"), {}), "failed", "administration"],
    ["lost" as never, "failed", "cut off"],
  ];
  for (const [work, outcome, detail] of cases) {
    const { fake, repo, seen, turn, end } = open(typeof work === "string" ? () => "lost" : work);
    await turn("one");
    await turn("two");
    const head = repo.head();
    await end();
    expect(lastResult(repo)).toMatchObject({ outcome });
    expect(String(lastResult(repo).detail)).toContain(detail);
    expect(repo.head()).toBe(head);
    expect(new Journal(repo.runtime, "session-1").mark()).toMatchObject({ reflected: 0, failures: 1 });
    expect(existsSync(seen.jobs[0]!.worktree)).toBe(false);
    expect(fake.notes.filter((note) => note.type === "warning")).toEqual([]);
    fake.dispose();
  }
});

test("a job that finds nothing counts as done; one that meets a changed memory reports the conflict", async () => {
  const first = open(() => ({ report: "Summary: nothing" }));
  await first.turn("one");
  await first.turn("two");
  await first.end();
  expect(lastResult(first.repo).outcome).toBe("no_changes");
  expect(new Journal(first.repo.runtime, "session-1").mark().reflected).toBe(4);
  first.fake.dispose();
  const { repo, turn, end } = open(keep("reference/same.md", file("Theirs", "job")));
  await turn("one");
  await turn("two");
  repo.write(() => new Map([["reference/same.md", file("Ours", "session")]]), "meanwhile");
  await end();
  expect(lastResult(repo)).toMatchObject({ outcome: "merge_conflict", detail: "reference/same.md" });
  expect(repo.read("reference/same.md")).toContain("session");
  expect(repo.status()).toEqual([]);
});

test("a compaction is reflected on at the next good end of a turn, an interrupted turn is not", async () => {
  const { fake, seen, turn } = open(() => ({}));
  fake.setSettings("memory", { reflection: { trigger: { stepCount: 0 } } });
  await turn("one");
  await fake.fire("session_compact", {});
  await turn("two", "Done.", { aborted: true });
  expect(seen.jobs).toHaveLength(0);
  await turn("three");
  expect(seen.jobs).toHaveLength(1);
  expect(readFileSync(join(seen.jobs[0]!.dir, "task.md").replace("task.md", "ledger.json"), "utf8")).toContain('"trigger":"compaction"');
});

test("a job whose session is gone is completed by the next one", async () => {
  const { fake, repo, seen, turn } = open(keep("reference/rule.md", file("Rule", "text")));
  await turn("one");
  await turn("two");
  await fake.fire("session_shutdown", { reason: "quit" });
  const state = join(repo.runtime, "reflection", "state.json");
  const saved = JSON.parse(readFileSync(state, "utf8"));
  // Its supervisor ended after the session did.
  saved.active.supervisor = 2 ** 30;
  writeFileSync(state, JSON.stringify(saved));
  const proof = readFileSync(guardFile(seen.jobs[0]!.message), "utf8");
  writeFileSync(join(seen.jobs[0]!.dir, "outcome.json"), JSON.stringify({ code: 0, signal: null, timedOut: false, proof, worktree: seen.jobs[0]!.worktree }));
  await fake.fire("session_start", { reason: "startup" });
  expect(repo.read("reference/rule.md")).toBeUndefined();
  await turn("three");
  expect(repo.read("reference/rule.md")).toContain("text");
  expect(lastResult(repo)).toMatchObject({ outcome: "merged", seen: true });
});

const part = (conversation: string, bytes = 10): Part => ({ conversation, from: 0, to: 1, backlogRemaining: 0, bytes });
const request = (trigger: Request["trigger"], conversation: string, origin?: Request["origin"]): Request => ({ trigger, parts: [part(conversation)], ...(origin ? { origin } : {}) });

test("one job runs, one waits; waiting requests join and the stronger one leads", () => {
  const { repo } = open();
  const schedule = new Schedule(repo);
  expect(schedule.reserve(request("steps", "a"))).toMatchObject({ status: "active", run: { id: "run-1" } });
  expect(schedule.reserve(request("dream", "b", "idle")).status).toBe("pending");
  expect(schedule.reserve({ ...request("manual", "c"), focus: "tests" }).status).toBe("pending");
  expect(schedule.reserve(request("steps", "d")).status).toBe("pending");
  expect(schedule.state().pending!.request).toMatchObject({ trigger: "manual", focus: "tests", parts: [{ conversation: "b" }, { conversation: "c" }, { conversation: "d" }] });
  const { next } = schedule.complete("run-1", "no_changes", undefined, trigger);
  expect(next).toMatchObject({ id: "run-2", request: { trigger: "manual" } });
  expect(schedule.complete("run-1", "failed", undefined, trigger).next).toBeUndefined();
  expect(schedule.state().active!.id).toBe("run-2");
  const many = Array.from({ length: 40 }, (_, i) => request("steps", `c${i}`)).reduce(merge);
  expect([many.parts.length, many.parts[0]!.conversation]).toEqual([32, "c8"]);
  expect(merge({ trigger: "steps", parts: [part("x", 3e6)] }, { trigger: "steps", parts: [part("y", 3e6)] }).parts.map((item) => item.conversation)).toEqual(["y"]);
});

test("after three lasting or six passing failures automatic jobs pause, try every six hours, and a success ends it", () => {
  for (const [retryable, count] of [[false, 3], [true, 6]] as const) {
    const { fake, repo } = open();
    const schedule = new Schedule(repo);
    const fail = (now: number) => {
      const reserved = schedule.reserve(request("dream", "a", "manual"), now);
      if (reserved.status !== "active") throw new Error(reserved.status);
      return schedule.complete(reserved.run.id, "failed", { reason: "child_exit", detail: "", retryable }, trigger, now).parkedNow;
    };
    expect(Array.from({ length: count }, (_, i) => fail(i))).toEqual([...Array.from({ length: count - 1 }, () => false), true]);
    const hour = 3_600_000;
    expect(schedule.reserve(request("steps", "a"), 5 * hour).status).toBe("parked");
    const probe = schedule.reserve(request("steps", "a"), 7 * hour);
    expect(probe.status).toBe("active");
    schedule.complete(schedule.state().active!.id, "failed", { reason: "x", detail: "", retryable }, trigger, 7 * hour);
    expect(schedule.reserve(request("steps", "a"), 12 * hour).status).toBe("parked");
    expect(schedule.reserve(request("manual", "a"), 12 * hour).status).toBe("active");
    schedule.complete(schedule.state().active!.id, "merged", undefined, trigger);
    expect(schedule.state().park).toEqual({ streak: 0 });
    fake.dispose();
  }
});

test("a pause is told once, with what helps", async () => {
  const { fake, repo, turn, end } = open(() => ({ code: 1, stderr: 'Error: Model "x/y" not found' }));
  await turn("one");
  await turn("two");
  await end();
  for (let i = 0; i < 2; i++) {
    fake.shared.service<ReflectionService>("reflection").request("");
    await end();
  }
  const told = fake.notes.filter((note) => note.type === "warning");
  expect(told).toHaveLength(1);
  expect(told[0]!.message).toContain("paused after 3 failures");
  expect(told[0]!.message).toContain("models.categories");
  expect(settle(repo).park.parkedAt).toBeDefined();
  expect(fake.status.get("memory")).toEndWith(" paused");
});

test("after a failure automatic reflection waits five seconds, doubling up to five minutes", () => {
  const { repo } = open();
  const journal = new Journal(repo.runtime, "c");
  journal.add([1, 2].flatMap((n): Row[] => [{ kind: "assistant", text: "a", at: "", line: `${n}`, message: `${n}` }]));
  const schedule = new Schedule(repo);
  const waits = Array.from({ length: 8 }, () => (journal.failed(0), Date.parse(journal.mark().nextAt!) / 1000));
  expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300, 300]);
  expect(schedule.due(journal, trigger, 299_000)).toBeUndefined();
  expect(schedule.due(journal, trigger, 300_000)?.trigger).toBe("steps");
});

test("a window ends with a complete message, takes the oldest first, and never gets stuck", () => {
  const { repo } = open();
  const journal = new Journal(repo.runtime, "c");
  const row = (message: string, line: string, size: number, kind: Row["kind"] = "assistant"): Row => ({ kind, text: "x".repeat(size), at: "", line, message });
  journal.add([row("a", "a1", 900), row("a", "a2", 10, "tool_call"), row("b", "b1", 100), row("c", "c1", 100), row("d", "d1", 5, "tool_call")]);
  const first = journal.window(500)!;
  expect([first.from, first.to, first.backlogRemaining]).toEqual([0, 2, 3]);
  journal.finish(first);
  expect(journal.window(250)).toMatchObject({ from: 2, to: 3 });
  expect(journal.window()).toMatchObject({ from: 2, to: 5, backlogRemaining: 0 });
  journal.finish(journal.window()!);
  expect(journal.window()).toBeUndefined();
  expect(journal.backlog()).toEqual({ steps: 0, bytes: 0 });
});

test("a dream needs time, material and permission; asked for, it always runs", async () => {
  const { fake, repo, seen, turn } = open(() => ({}));
  fake.setSettings("memory", { reflection: { enabled: false } });
  await turn("short");
  const { dream } = defaults;
  expect(dreamRefusal("idle", dream, repo.runtime)).toContain("too little");
  expect(dreamRefusal("pressure", dream, repo.runtime)).toBeUndefined();
  await turn("x".repeat(9000));
  expect(dreamRefusal("idle", dream, repo.runtime)).toBeUndefined();
  expect(dreamRefusal("shutdown", { ...dream, shutdownLaunch: false }, repo.runtime)).toContain("turned off");
  expect(dreamRefusal("idle", { ...dream, enabled: false }, repo.runtime)).toContain("turned off");
  writeFileSync(join(repo.runtime, "dream.json"), JSON.stringify({ lastDreamAt: new Date().toISOString() }));
  expect(dreamRefusal("idle", dream, repo.runtime)).toContain("recent");
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(seen.jobs).toHaveLength(0);
  await fake.fire("session_start", { reason: "startup" });
  await fake.run("dream", "--to reference/plan.md about tests");
  expect(seen.jobs).toHaveLength(1);
  const [job] = seen.jobs;
  expect(job!.task).toContain("Change only this file: reference/plan.md");
  expect(job!.task).toContain("about tests");
  for (const name of ["SYSTEM_TOKENS_PATH", "MEMORY_USAGE_PATH", "SKILLS_USAGE_PATH", "DREAM_STATE_PATH", "DREAM_POLICY_PATH", "AUDIT_PATH"]) expect(JSON.parse(readFileSync(job!.env[name]!, "utf8"))).toBeDefined();
  expect([...job!.inputs].sort()).toEqual(Object.entries(job!.env).filter(([name]) => name.endsWith("_PATH")).map(([, path]) => path).sort());
  expect([job!.env.SYSTEM_TOKEN_BUDGET, job!.env.SYSTEM_TOKEN_TARGET]).toEqual(["30000", "24000"]);
});

test("leaving a session starts a dream when enough has happened; replacing it does not", async () => {
  for (const [reason, jobs] of [["new", 0], ["quit", 1]] as const) {
    const { fake, seen, turn } = open(() => ({}));
    fake.setSettings("memory", { reflection: { enabled: false } });
    await turn("x".repeat(9000));
    await fake.fire("session_shutdown", { reason });
    expect(seen.jobs).toHaveLength(jobs);
    fake.dispose();
  }
});

test("a dream that touches another file than the one it was given is refused", async () => {
  const { fake, repo, turn, end } = open(keep("reference/other.md", file("Other", "x")));
  await turn("one");
  await fake.run("dream", "--to reference/plan.md");
  await end();
  expect(lastResult(repo)).toMatchObject({ outcome: "failed", reason: "invalid_target" });
});

test("conversations are ranked by focus, open steps and age, and packed within the limits", () => {
  const { repo } = open();
  const now = Date.now();
  const add = (name: string, size: number, daysAgo: number, words = "") =>
    new Journal(repo.runtime, name).add([{ kind: "assistant", text: `${words} ${"x".repeat(size)}`, at: new Date(now - daysAgo * 86_400_000).toISOString(), line: "1", message: "1" }]);
  add("old", 100, 60);
  add("new", 100, 0);
  add("big", 200_000, 0);
  add("about", 100, 60, "database schema");
  const rank = (focus?: string) => rankConversations(repo.runtime, defaults.dream, undefined, focus, undefined, now);
  expect(rank().map((item) => item.conversation)).toEqual(["new", "big", "about", "old"]);
  expect(rank("schema database")[0]!.conversation).toBe("about");
  expect(pack(rank(), defaults.dream).map((item) => item.conversation)).toEqual(["new", "about", "old"]);
  expect(pack(rank(), { ...defaults.dream, autoSelectMax: 1 })).toHaveLength(1);
});

test("the audit finds broken links, copies, misplaced files and bad headers, but not examples", () => {
  const { repo } = open();
  repo.init(seeds());
  expect(audit(repo.dir)).toEqual([]);
  const put = (path: string, text: string) => (mkdirSync(join(repo.dir, path, ".."), { recursive: true }), writeFileSync(join(repo.dir, path), text));
  put("reference/a.md", file("A", "[[reference/b]] [[gone]] [x](b.md) [y](../../out.md) [z](https://x.y) `[[example]]`\n```\n[[fenced]]\n```\n"));
  put("reference/b.md", file("B", "same"));
  put("reference/c.md", file("C", "same"));
  put("loose.md", "x");
  put("system/bad.md", "no header");
  const issues = audit(repo.dir, { total: 90, budget: 100 }).map((issue) => `${issue.code} ${issue.path} ${issue.detail}`);
  expect(issues).toEqual([
    expect.stringContaining("path_orphan loose.md"),
    "link_dangling reference/a.md gone",
    expect.stringContaining("link_dangling reference/a.md ../../out.md"),
    "content_duplicate reference/c.md same text as reference/b.md",
    expect.stringContaining("frontmatter_invalid system/bad.md"),
    expect.stringContaining("system_pressure"),
  ]);
});

test("reads of memory files and skills are counted, the always visible part is not", () => {
  const { repo } = open();
  repo.init(seeds());
  const counter = new UsageCounter(repo.runtime, repo.dir);
  for (const path of ["reference/a.md", "reference/a.md", "skills/x/SKILL.md", "system/persona.md", ".git/config", "../elsewhere"]) counter.read(join(repo.dir, path));
  counter.flush();
  expect(Object.entries(readUsage(repo.runtime, "memory")).map(([name, { count }]) => [name, count])).toEqual([["reference/a.md", 2], ["skills/x/SKILL.md", 1]]);
  expect(Object.keys(readUsage(repo.runtime, "skills"))).toEqual(["x"]);
});

test("the sandbox names what may be written, and is refused or left out when it is missing", () => {
  const inner = { command: "/bin/echo", args: ["a"], cwd: "/tmp" };
  const mac = sandboxed("auto", inner, { writable: ["/tmp"], hidden: ["/private/other"], fixed: ["/tmp/engine.json"] }, "darwin");
  if (process.platform === "darwin") {
    expect(mac.command).toBe("/usr/bin/sandbox-exec");
    expect(mac.args[1]).toContain("(deny file-write*)");
    expect(mac.args.slice(-2)).toEqual(["/bin/echo", "a"]);
  }
  expect(sandboxed("off", inner, { writable: [], hidden: [] })).toEqual({ command: "/bin/echo", args: ["a"] });
  expect(sandboxed("auto", inner, { writable: [], hidden: [] }, "win32").missing).toContain("win32");
  expect(() => sandboxed("required", inner, { writable: [], hidden: [] }, "win32")).toThrow("No sandbox");
});

/** A moved agent folder holds the memory: the job's own folders lie inside it, beside the parent repository and another project. */
function movedAgentFolder() {
  const agent = mkdtempSync(join(realpathSync(tmpdir()), "agent-"));
  const agents = join(agent, "memory", "agents");
  const run = join(agents, "mine", "runtime", "reflection", "runs", "run-1");
  const paths = {
    agent,
    worktree: join(agents, "mine", "runtime", "worktrees", "w"),
    tmp: join(run, "tmp"),
    session: join(run, "session"),
    parent: join(agents, "mine", "repo", ".git"),
    other: join(agents, "other", "repo"),
  };
  for (const dir of [paths.worktree, paths.tmp, paths.session, paths.parent, paths.other]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(paths.other, "x.md"), "of another project");
  const limits = { writable: [paths.worktree, paths.tmp, agent, paths.session], hidden: [join(agents, "other")], fixed: [join(agent, "engine.json"), join(agent, "memory")] };
  return { paths, limits };
}

test("with the memory inside the agent folder, the sandbox still hides other projects and keeps the parent repository read-only", () => {
  if (process.platform !== "linux") return;
  const { paths, limits } = movedAgentFolder();
  const tries = [`cat ${paths.other}/x.md`, `: > ${paths.parent}/probe`, `: > ${paths.worktree}/a`, `: > ${paths.tmp}/m`, `: > ${paths.session}/s`, `: > ${paths.agent}/auth.json`];
  const script = tries.map((line, i) => `(${line}) 2>/dev/null && echo ${i}`).join("; ");
  const wrapped = sandboxed("required", { command: "/bin/sh", args: ["-c", script], cwd: paths.worktree }, limits);
  const done = spawnSync(wrapped.command, wrapped.args, { encoding: "utf8" });
  expect(done.stdout.trim().split("\n")).toEqual(["2", "3", "4", "5"]);
});

test("the macOS profile lets the last rule for a path decide the same way", () => {
  const { paths, limits } = movedAgentFolder();
  const profile = sandboxed("required", { command: "/bin/echo", args: [], cwd: paths.worktree }, limits, "darwin", () => "/usr/bin/sandbox-exec").args[1]!;
  const rules = profile.split("\n").flatMap((line) => {
    const [, verdict = "", ops = ""] = /^\((allow|deny) ((?:[a-z*-]+ ?)+)/.exec(line) ?? [];
    return verdict ? [{ allow: verdict === "allow", ops: ops.trim().split(" "), folders: [...line.matchAll(/\(subpath ("[^"]+")\)/g)].map((match) => JSON.parse(match[1]!) as string) }] : [];
  });
  // Seatbelt takes the last rule that matches.
  const allowed = (op: string, path: string) =>
    rules.findLast((rule) => (rule.ops.includes(op) || rule.ops.includes("default")) && (rule.folders.length === 0 || rule.folders.some((folder) => path.startsWith(`${folder}/`))))!.allow;
  expect(allowed("file-read*", `${paths.other}/x.md`)).toBe(false);
  expect(allowed("file-write*", `${paths.other}/x.md`)).toBe(false);
  expect(allowed("file-write*", `${paths.parent}/probe`)).toBe(false);
  expect(allowed("file-write*", `${paths.agent}/engine.json/x`)).toBe(false);
  for (const path of [paths.worktree, paths.tmp, paths.session, paths.agent]) expect(allowed("file-write*", `${path}/a`)).toBe(true);
  expect(allowed("file-read*", `${paths.parent}/HEAD`)).toBe(true);
});

test("the headline is the first sentence of the summary", () => {
  expect(headline("# Report\n\n1. **Summary**: Found `it`. More.\n")).toBe("Found it.");
  expect(headline("Summary:\nTwo things")).toBe("Two things");
  expect(headline("Just text")).toBe("Just text");
  expect(headline("")).toBe("");
});

test("settings of a project lie over the general ones, group by group", () => {
  const settings = effective({ reflection: { trigger: { stepCount: 9 } } as never, projects: { "/p": { reflection: { sandbox: "off" }, nudge: { enabled: false } } } }, "/p");
  expect(settings.reflection).toEqual({ ...defaults.reflection, trigger: { stepCount: 9, onCompaction: true }, sandbox: "off" });
  expect(settings.nudge).toEqual({ enabled: false, everyUserTurns: 10 });
});
