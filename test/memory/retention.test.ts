import { afterEach, expect, jest, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactsQueue } from "../../src/memory/facts.ts";
import { identityOf } from "../../src/memory/files.ts";
import { Journal, type Row } from "../../src/memory/journal.ts";
import { seeds } from "../../src/memory/prompts.ts";
import { Repo } from "../../src/memory/repo.ts";
import { retain, retentionDue, runtimeCheck, sweepHost, type RuntimeLimits } from "../../src/memory/retention.ts";
import { Schedule } from "../../src/memory/schedule.ts";
import { defaults } from "../../src/memory/settings.ts";
import { file, world } from "./support.ts";

const limits: RuntimeLimits = defaults.runtime;
const day = 86_400_000;
let dispose = () => {};
afterEach(() => dispose());

/** Makes a record look as if nothing touched it for that many days. */
function age(dir: string, days: number): void {
  const at = new Date(Date.now() - days * day);
  for (const name of readdirSync(dir)) utimesSync(join(dir, name), at, at);
  utimesSync(dir, at, at);
}
const rowsOf = (spec: { env: Record<string, string> }) =>
  (JSON.parse(readFileSync(spec.env.TRANSCRIPT_PATH!, "utf8")) as { conversations: { rows: Row[] }[] }).conversations.flatMap((part) => part.rows.map((row) => row.text));
const pass = (repo: Repo, more: Partial<RuntimeLimits> = {}) => retain(repo, { ...limits, ...more }, { reflectionEnabled: true, deadline: Date.now() + 60_000 });

test("a resumed session after its record went neither repeats old rows nor skips new ones", async () => {
  const facts: string[][] = [];
  const reflected: (string | undefined)[][] = [];
  const made = world({
    facts: ({ input }) => {
      facts.push((JSON.parse(readFileSync(input, "utf8")) as { entries: { rows: Row[] }[] }).entries.flatMap((entry) => entry.rows.map((row) => row.text!)));
      return [];
    },
    work: (spec) => {
      reflected.push(rowsOf(spec));
      return {};
    },
  });
  dispose = () => made.fake.dispose();
  const { fake, repo, turn, end } = made;
  fake.setSettings("memory", { facts: { debounceSettles: 1 }, reflection: { trigger: { stepCount: 2 } }, dream: { enabled: false } });
  await turn("one", "first answer");
  await turn("two", "second answer");
  await end();
  expect(reflected).toEqual([["one", "first answer", "two", "second answer"]]);
  expect(facts.flat()).toEqual(["one", "first answer", "two", "second answer"]);
  const journal = new Journal(repo.runtime, "session-1");
  // Reflected on and idle for less than a week: it stays.
  expect((await pass(repo)).kept).toEqual({ "session-1": "recent" });
  age(journal.dir, 8);
  expect((await pass(repo)).removed).toEqual(["session-1"]);
  expect(existsSync(journal.transcript)).toBe(false);
  expect(journal.mark().pruned?.through).toBe("m4:assistant");
  // The session goes on.
  await fake.fire("session_start", { reason: "resume" });
  await turn("three", "third answer");
  await turn("four", "fourth answer");
  await end();
  expect(facts.slice(2).flat()).toEqual(["three", "third answer", "four", "fourth answer"]);
  expect(reflected[1]).toEqual(["three", "third answer", "four", "fourth answer"]);
  expect(journal.rows().map((row) => row.text)).toEqual(["one", "first answer", "two", "second answer", "three", "third answer", "four", "fourth answer"]);
  expect(journal.mark()).toMatchObject({ reflected: 8, reflectedSteps: 4 });
  expect(journal.mark().pruned).toBeUndefined();
});

function memory() {
  const made = world();
  dispose = () => made.fake.dispose();
  made.repo.init(seeds());
  const record = (name: string, texts: string[], reflected: number, days: number) => {
    const journal = new Journal(made.repo.runtime, name);
    journal.add(texts.map((text, i) => ({ kind: i % 2 ? "assistant" : "user", text, at: new Date().toISOString(), line: `${name}-${i}`, message: `${name}-${i}` }) as Row));
    if (reflected) journal.setMark({ reflected });
    new FactsQueue(made.repo).add(journal);
    new FactsQueue(made.repo).done(new FactsQueue(made.repo).pending());
    age(journal.dir, days);
    return journal;
  };
  return { ...made, record };
}

test("what was not reflected on stays unless the person allows it, and then only while reflection works", async () => {
  const { repo, record } = memory();
  const never = record("never", ["a", "b"], 0, 30);
  const partly = record("partly", ["a", "b", "c", "d"], 2, 10);
  expect((await pass(repo)).kept).toEqual({ never: "unreflected-kept", partly: "unreflected-kept" });
  expect((await pass(repo, { discardUnreflectedJournals: true })).kept).toEqual({ partly: "recent" });
  expect(existsSync(never.dir)).toBe(false);
  age(partly.dir, 15);
  const results = join(new Schedule(repo).dir, "results");
  mkdirSync(results, { recursive: true });
  writeFileSync(join(results, "run-1.json"), JSON.stringify({ outcome: "failed", finishedAt: new Date().toISOString(), seen: true }));
  expect((await pass(repo, { discardUnreflectedJournals: true })).kept).toEqual({ partly: "reflection-failing" });
  writeFileSync(join(results, "run-2.json"), JSON.stringify({ outcome: "merged", finishedAt: new Date().toISOString(), seen: true }));
  expect((await pass(repo, { discardUnreflectedJournals: true })).removed).toEqual(["partly"]);
  expect(partly.mark().pruned?.through).toBe("partly-1");
  // The rows after the last reflected one come back as open work.
  partly.add(["a", "b", "c", "d", "e"].map((text, i) => ({ kind: "user", text, at: "", line: `partly-${i}`, message: `partly-${i}` }) as Row));
  expect(partly.window()?.rows.map((row) => row.text)).toEqual(["c", "d", "e"]);
});

test("a record whose facts wait or failed, or that a job reads, stays", async () => {
  const { repo, record } = memory();
  const failed = record("failed", ["a", "b"], 2, 30);
  new FactsQueue(repo).failed([{ conversation: "failed", from: 0, to: 2, at: "" }], "r", "child_exit", "boom");
  const busy = record("busy", ["a", "b"], 2, 30);
  const waiting = record("waiting", ["a", "b"], 2, 30);
  waiting.add([{ kind: "user", text: "c", at: "", line: "waiting-2", message: "waiting-2" }]);
  waiting.setMark({ reflected: 3 });
  new FactsQueue(repo).add(waiting);
  age(waiting.dir, 30);
  const schedule = new Schedule(repo);
  schedule.reserve({ trigger: "manual", parts: [{ conversation: "busy", from: 0, to: 2, bytes: 1, backlogRemaining: 0 }] });
  expect((await pass(repo)).kept).toEqual({ busy: "reserved", failed: "facts-pending", waiting: "facts-pending" });
  expect([waiting, failed, busy].every((journal) => existsSync(journal.transcript))).toBe(true);
});

test("a pass that runs out of time goes on where it stopped, and runs at most twice a day", async () => {
  const { repo, record } = memory();
  for (const name of ["a", "b", "c"]) record(name, ["x", "y"], 2, 30);
  const stopped = await retain(repo, limits, { reflectionEnabled: true, deadline: 0 });
  expect(stopped.finished).toBe(false);
  expect(retentionDue(repo)).toBe(true);
  expect((await pass(repo)).removed).toEqual(["a", "b", "c"]);
  expect(retentionDue(repo)).toBe(false);
  expect(retentionDue(repo, Date.now() + 13 * 3_600_000)).toBe(true);
});

test("results of runs go after a month, and /doctor warns from 80% of the size limit", async () => {
  const { repo } = memory();
  const results = join(new Schedule(repo).dir, "results");
  mkdirSync(results, { recursive: true });
  writeFileSync(join(results, "run-1.json"), JSON.stringify({ outcome: "merged", finishedAt: new Date(Date.now() - 31 * day).toISOString(), seen: true }));
  writeFileSync(join(results, "run-2.json"), JSON.stringify({ outcome: "merged", finishedAt: new Date(Date.now() - 29 * day).toISOString(), seen: true }));
  await pass(repo);
  expect(readdirSync(results)).toEqual(["run-2.json"]);
  writeFileSync(join(repo.runtime, "big"), "x".repeat(100_000));
  const near = runtimeCheck(repo.runtime, { ...limits, maxBytes: 110_000 });
  expect(near.status).toBe("WARN");
  expect(near.message).toMatch(/^runtime\/ holds \d+ KiB \(\d+% of 107 KiB\); largest: big 100 KiB/);
  expect(near.message).toContain("raise memory.runtime.maxBytes");
  expect(runtimeCheck(repo.runtime, { ...limits, maxBytes: 10_000_000 }).status).toBe("OK");
  expect(runtimeCheck(repo.runtime, { ...limits, maxBytes: 0 }).message).toContain("no limit");
});

test("the round over all memories takes 25 a slice, leaves out those of this process, and comes again after a week", async () => {
  const { fake, repo } = memory();
  const root = fake.shared.configRoot();
  const ids = Array.from({ length: 30 }, (_, i) => `other-${String(i).padStart(2, "0")}`);
  for (const id of ids) {
    const other = new Repo(root, id);
    other.init(new Map([["system/a.md", file("A", "a")]]));
    const journal = new Journal(other.runtime, "talk");
    journal.add([{ kind: "user", text: "x", at: "", line: "talk-0", message: "talk-0" }]);
    journal.setMark({ reflected: 1 });
    age(journal.dir, 30);
  }
  const hosted = new Set([ids[0]!]);
  const first = await sweepHost(root, { hosted, limits });
  expect(first).toHaveLength(25);
  expect(existsSync(new Journal(new Repo(root, ids[0]!).runtime, "talk").transcript)).toBe(true);
  expect(existsSync(new Journal(new Repo(root, ids[1]!).runtime, "talk").transcript)).toBe(false);
  const second = await sweepHost(root, { hosted, limits });
  expect([...first, ...second]).toEqual(readdirSync(join(root, "memory", "agents")).sort());
  expect(existsSync(new Journal(new Repo(root, ids[29]!).runtime, "talk").transcript)).toBe(false);
  expect(await sweepHost(root, { hosted, limits })).toEqual([]);
  expect((await sweepHost(root, { hosted, limits, now: Date.now() + 8 * day })).length).toBeGreaterThan(0);
  expect(repo.exists()).toBe(true);
});

test("a record that comes back from another branch of the session finds its place by the row, not by the count", async () => {
  const { repo, record } = memory();
  const row = (name: string): Row => ({ kind: "user", text: name, at: "", line: name, message: name });
  const journal = record("talk", ["old-0", "old-1", "a", "b"], 4, 30);
  expect((await pass(repo)).removed).toEqual(["talk"]);
  // The session now holds only the last two of those rows and a new one.
  journal.add(["talk-2", "talk-3", "c"].map(row));
  expect(journal.window()?.rows.map((item) => item.text)).toEqual(["c"]);
});

test("a session with a screen cleans up its own memory and a slice of the others half a minute after it starts", async () => {
  const { fake, repo, record } = memory();
  const journal = record("old-talk", ["x", "y"], 2, 30);
  const other = new Repo(fake.shared.configRoot(), "other");
  other.init(new Map([["system/a.md", file("A", "a")]]));
  const foreign = new Journal(other.runtime, "talk");
  foreign.add([{ kind: "user", text: "x", at: "", line: "t", message: "t" }]);
  foreign.setMark({ reflected: 1 });
  age(foreign.dir, 30);
  jest.useFakeTimers();
  try {
    await fake.fire("session_start", { reason: "startup" });
    jest.advanceTimersByTime(30_000);
  } finally {
    jest.useRealTimers();
  }
  for (let i = 0; i < 100 && (existsSync(journal.transcript) || existsSync(foreign.transcript)); i++) await Bun.sleep(10);
  expect([existsSync(journal.transcript), existsSync(foreign.transcript), repo.exists()]).toEqual([false, false, true]);
});

test("the round over the others keeps a record as long as the settings of its own project say", async () => {
  const { fake } = memory();
  const root = fake.shared.configRoot();
  const keeping = join(fake.home, "keeping");
  const named = join(fake.home, "named");
  for (const folder of [keeping, named, join(fake.home, "plain")]) mkdirSync(folder, { recursive: true });
  fake.setSettings("memory", { projects: { [keeping]: { runtime: { retentionDays: 365 } }, [named]: { agent: "shared-notes", runtime: { retentionDays: 90 } } } });
  const record = (id: string) => {
    const other = new Repo(root, id);
    other.init(new Map([["system/a.md", file("A", "a")]]));
    const journal = new Journal(other.runtime, "talk");
    journal.add([{ kind: "user", text: "x", at: "", line: "t", message: "t" }]);
    journal.setMark({ reflected: 1 });
    age(journal.dir, 30);
    return journal;
  };
  const kept = record(identityOf(undefined, keeping));
  const shared = record(identityOf("shared-notes", named));
  const plain = record(identityOf(undefined, join(fake.home, "plain")));
  jest.useFakeTimers();
  try {
    await fake.fire("session_start", { reason: "startup" });
    jest.advanceTimersByTime(30_000);
  } finally {
    jest.useRealTimers();
  }
  for (let i = 0; i < 100 && existsSync(plain.transcript); i++) await Bun.sleep(10);
  expect([existsSync(plain.transcript), existsSync(kept.transcript), existsSync(shared.transcript)]).toEqual([false, true, true]);
});

test("the round over the others finds the memory a worktree's project settings speak of, and widens for a folder that is gone", async () => {
  const { fake } = memory();
  const root = fake.shared.configRoot();
  const main = join(fake.home, "main");
  mkdirSync(main);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  git(main, "init", "-q");
  writeFileSync(join(main, "a.txt"), "a");
  git(main, "add", "-A");
  git(main, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init");
  const linked = join(fake.home, "linked");
  git(main, "worktree", "add", "-q", linked);
  const record = (id: string) => {
    const other = new Repo(root, id);
    other.init(new Map([["system/a.md", file("A", "a")]]));
    const journal = new Journal(other.runtime, "talk");
    journal.add([{ kind: "user", text: "x", at: "", line: "t", message: "t" }]);
    journal.setMark({ reflected: 1 });
    age(journal.dir, 30);
    rmSync(join(other.runtime, "retention.json"), { force: true });
    return journal;
  };
  const round = async (projects: Record<string, unknown>) => {
    const shared = record(identityOf(undefined, main, "git"));
    const plain = record(identityOf(undefined, join(fake.home, "plain")));
    rmSync(join(root, "memory", "runtime-sweep.json"), { force: true });
    fake.setSettings("memory", { projects });
    jest.useFakeTimers();
    try {
      await fake.fire("session_start", { reason: "startup" });
      jest.advanceTimersByTime(30_000);
    } finally {
      jest.useRealTimers();
    }
    for (let i = 0; i < 100 && !existsSync(join(root, "memory", "runtime-sweep.json")); i++) await Bun.sleep(10);
    return [existsSync(shared.transcript), existsSync(plain.transcript)];
  };
  // The sessions in the worktree keep the memory of the main checkout under these settings.
  expect(await round({ [linked]: { runtime: { retentionDays: 365 } } })).toEqual([true, false]);
  await fake.fire("session_shutdown", { reason: "quit" });
  // Which memory a gone folder had cannot be told.
  expect(await round({ [join(fake.home, "gone")]: { runtime: { retentionDays: 365 } } })).toEqual([true, true]);
});
