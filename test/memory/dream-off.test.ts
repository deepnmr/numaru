// Dreams nobody asked for stop when they are turned off, wherever they stand by then, and cost nothing: the
// conversations stay open, and the run counts neither as a dream nor as a failure.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardFile, showLimits } from "../../src/memory/confine.ts";
import { dreamSwitch } from "../../src/memory/dream.ts";
import { Journal } from "../../src/memory/journal.ts";
import { seeds } from "../../src/memory/prompts.ts";
import { Tidy } from "../../src/memory/reflect.ts";
import type { Repo } from "../../src/memory/repo.ts";
import { Schedule, type DreamSwitch, type Origin, type Request } from "../../src/memory/schedule.ts";
import { defaults } from "../../src/memory/settings.ts";
import { file, world, type Work } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());
const learn: Work = ({ worktree }) => {
  writeFileSync(join(worktree, "reference", "dreamt.md"), file("Dreamt", "text"));
  return { report: "Summary: Dreamt." };
};
function open(work: Work = learn) {
  const made = world({ work });
  dispose = () => made.fake.dispose();
  made.repo.init(seeds());
  const set = (dream: Record<string, unknown>, reflection = false) =>
    made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { enabled: reflection, trigger: { stepCount: 2 } }, dream: { idleMinutes: 0, ...dream } });
  set({});
  const held = () => made.fake.notes.filter(({ message }) => message.includes("on hold"));
  return { ...made, set, held };
}
const long = "x".repeat(9000);
const dreamt = (repo: Repo) => repo.read("reference/dreamt.md") !== undefined;
const results = (repo: Repo) => {
  const dir = join(repo.runtime, "reflection", "results");
  return existsSync(dir) ? readdirSync(dir).sort().map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, unknown>) : [];
};
const mark = (repo: Repo) => new Journal(repo.runtime, "session-1").mark();
/** Nothing of the dream is left, and the next one may take the same conversation. */
function untouched(repo: Repo, head: string | undefined) {
  expect(repo.head()).toBe(head);
  expect(existsSync(join(repo.runtime, "dream.json"))).toBe(false);
  expect(mark(repo)).toMatchObject({ reflected: 0, failures: 0 });
  expect(new Schedule(repo).state()).toMatchObject({ park: { streak: 0 } });
  expect(new Schedule(repo).state().active).toBeUndefined();
  expect(repo.run(["branch", "--format=%(refname:short)"]).stdout.trim()).toBe("main");
}

test("a dream that waits behind a reflection is dropped when dreams are turned off, and by the next session too", async () => {
  for (const restart of [false, true]) {
    const { fake, repo, seen, turn, end, set } = open(() => ({ code: 1, stderr: "TypeError: broken" }));
    set({}, true);
    await turn(long);
    await turn("two");
    expect(seen.jobs.map(({ kind }) => kind)).toEqual(["reflection"]);
    await fake.fire("session_shutdown", { reason: "quit" });
    expect(new Schedule(repo).state().pending?.request).toMatchObject({ trigger: "dream", origin: "shutdown" });
    set({ enabled: false }, false);
    if (restart) {
      await fake.fire("session_start", { reason: "startup" });
      await turn("three");
      // The reflection is still at work; the dream behind it is gone already.
      expect(new Schedule(repo).state()).toMatchObject({ active: { request: { trigger: "steps" } } });
      expect(new Schedule(repo).state().pending).toBeUndefined();
    }
    await end();
    expect(seen.jobs).toHaveLength(1);
    expect(new Schedule(repo).state().active).toBeUndefined();
    expect(new Schedule(repo).state().pending).toBeUndefined();
    expect(mark(repo).reflected).toBe(0);
    fake.dispose();
  }
});

test("a dream at work is thrown away at its end when dreams were turned off, whatever became of it", async () => {
  for (const work of [learn, () => ({}), () => ({ code: 1, stderr: "TypeError: broken" }), () => ({ timedOut: true }), () => "lost"] as Work[]) {
    const { fake, repo, seen, turn, end, set } = open(work);
    await turn(long);
    const head = repo.head();
    await fake.fire("session_shutdown", { reason: "quit" });
    expect(seen.jobs).toHaveLength(1);
    set({ enabled: false });
    await end();
    untouched(repo, head);
    expect(results(repo)).toMatchObject([{ outcome: "no_changes", reason: "stale_dream" }]);
    expect(fake.notes).toEqual([]);
    // Turned on again, the next dream gets the conversation the last one did not finish.
    set({});
    await fake.fire("session_shutdown", { reason: "quit" });
    expect(seen.jobs).toHaveLength(2);
    expect(readFileSync(seen.jobs[1]!.env.TRANSCRIPT_PATH!, "utf8")).toContain('"message": "m1"');
    fake.dispose();
  }
});

test("a dream whose session is gone is thrown away by the next session", async () => {
  const { fake, repo, seen, turn, set } = open();
  await turn(long);
  const head = repo.head();
  await fake.fire("session_shutdown", { reason: "quit" });
  const [job] = seen.jobs;
  writeFileSync(join(job!.dir, "outcome.json"), JSON.stringify({ code: 0, signal: null, timedOut: false, proof: readFileSync(guardFile(job!.message), "utf8"), worktree: job!.worktree }));
  set({ enabled: false });
  await fake.fire("session_start", { reason: "startup" });
  await turn("again");
  untouched(repo, head);
});

test("a dream the person asked for goes on, and what was merged before stays", async () => {
  const asked = open();
  await asked.turn(long);
  await asked.fake.run("dream");
  asked.set({ enabled: false });
  await asked.end();
  expect(dreamt(asked.repo)).toBe(true);
  expect(mark(asked.repo).reflected).toBeGreaterThan(0);
  asked.fake.dispose();

  const { fake, repo, seen, turn, end, set } = open((spec, git) => {
    learn(spec, git);
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "dreamt");
    return {};
  });
  await turn(long);
  await fake.fire("session_shutdown", { reason: "quit" });
  // The session that merged it ended before it could say so.
  repo.run(["merge", "--no-ff", "--no-verify", "--quiet", "-m", "merge(dream): run-1", git(seen.jobs[0]!.worktree)]);
  set({ enabled: false });
  await end();
  expect(dreamt(repo)).toBe(true);
  expect(results(repo)).toMatchObject([{ outcome: "merged" }]);
  expect(mark(repo).reflected).toBeGreaterThan(0);
});
const git = (worktree: string) => `memory/${worktree.split("/").at(-1)}`;

/** One dream or reflection carried out by hand; the switch is asked anew at each step. */
async function carry(repo: Repo, request: Request, dreams: () => DreamSwitch) {
  let done = () => {};
  const tidy = new Tidy({
    repo,
    prepare: () => {},
    models: () => [],
    settings: () => ({ trigger: { ...defaults.reflection.trigger, dreams: dreams() }, timeoutMinutes: 1, sandbox: "off", people: defaults.people, compileWarnTokens: 30_000 }),
    agentDir: repo.root,
    identities: dirname(repo.root),
    warn: () => {},
    run: (spec) => {
      writeFileSync(join(spec.worktree, "reference", "dreamt.md"), file("Dreamt", "text"));
      mkdirSync(dirname(spec.message), { recursive: true });
      showLimits(guardFile(spec.message), "proof");
      const { promise, resolve } = Promise.withResolvers<void>();
      done = () => {
        writeFileSync(join(spec.dir, "outcome.json"), JSON.stringify({ code: 0, signal: null, timedOut: false, proof: "proof", worktree: spec.worktree }));
        resolve();
      };
      return { pid: process.pid, warning: undefined, ended: promise };
    },
  });
  tidy.request(request);
  done();
  await Bun.sleep(5);
  tidy.stop();
}

test("turned off at any moment of the check, a dream is either merged whole or leaves nothing", async () => {
  const seenOutcomes = new Set<string>();
  for (let on = 2; on < 12; on++) {
    const { fake, repo } = open();
    const head = repo.head();
    let asked = 0;
    await carry(repo, { trigger: "dream", origin: "idle", parts: [] }, () => (++asked <= on ? "on" : "off"));
    const [result] = results(repo);
    if (dreamt(repo)) expect(result).toMatchObject({ outcome: "merged" });
    else {
      untouched(repo, head);
      expect(result).toMatchObject({ outcome: "no_changes", reason: "stale_dream" });
    }
    seenOutcomes.add(String(result!.outcome));
    fake.dispose();
  }
  // Both ends were met, so the switch fell before the merge and after it.
  expect([...seenOutcomes].sort()).toEqual(["merged", "no_changes"]);
});

test("only dreams nobody asked for can be turned off", async () => {
  const cases: [Request["trigger"], Origin | undefined, boolean][] = [["dream", "idle", false], ["dream", "shutdown", false], ["dream", "pressure", false], ["dream", "manual", true], ["manual", undefined, true], ["steps", undefined, true]];
  for (const [trigger, origin, kept] of cases) {
    const { fake, repo } = open();
    await carry(repo, { trigger, parts: [], ...(origin ? { origin } : {}) }, () => "off");
    expect([trigger, origin, dreamt(repo)]).toEqual([trigger, origin, kept]);
    fake.dispose();
  }
});

test("a broken settings file holds a dream, tells it once in a session, and the corrected file decides", async () => {
  for (const enabled of [true, false]) {
    const { fake, repo, turn, end, set, held } = open();
    await turn(long);
    const head = repo.head();
    await fake.fire("session_shutdown", { reason: "quit" });
    const path = fake.api.settings.path();
    writeFileSync(path, "{ broken");
    await end();
    await turn("still broken");
    expect(held()).toHaveLength(1);
    expect(new Schedule(repo).state().active).toMatchObject({ request: { trigger: "dream" } });
    expect(results(repo)).toEqual([]);
    await fake.fire("session_start", { reason: "startup" });
    await turn("in another session");
    expect(held()).toHaveLength(2);
    expect(repo.head()).toBe(head);
    writeFileSync(path, "{}");
    set({ enabled });
    await fake.fire("session_start", { reason: "startup" });
    await turn("corrected");
    expect(dreamt(repo)).toBe(enabled);
    if (!enabled) untouched(repo, head);
    fake.dispose();
  }
});

test("a dream that waits stays in line while the settings are broken, and starts or goes once they are not", async () => {
  for (const enabled of [true, false]) {
    const { fake, repo, seen, turn, end, set, held } = open(() => ({}));
    set({}, true);
    await turn("one");
    await turn("two");
    await turn(long);
    await fake.fire("session_shutdown", { reason: "quit" });
    writeFileSync(fake.api.settings.path(), "{ broken");
    await end();
    expect(seen.jobs).toHaveLength(1);
    expect(held()).toHaveLength(1);
    expect(new Schedule(repo).state().active).toBeUndefined();
    expect(new Schedule(repo).state().pending?.request.trigger).toBe("dream");
    writeFileSync(fake.api.settings.path(), "{}");
    set({ enabled });
    await fake.fire("session_start", { reason: "startup" });
    await turn("three");
    expect(seen.jobs.map(({ kind }) => kind)).toEqual(enabled ? ["reflection", "dream"] : ["reflection"]);
    expect(new Schedule(repo).state().pending).toBeUndefined();
    fake.dispose();
  }
});

test("only an error at or above the switch, or a file that was not taken over, hides what the person wants", async () => {
  for (const problem of ["/x/settings.json is not valid JSON", "$: expected object", "$.memory: expected object", "$.memory.dream: expected object", "$.memory.dream.enabled: expected boolean", "$.memory.dream.enable: unknown key", "$.memory.projects./p.dream.enabled: expected boolean"])
    for (const enabled of [true, false]) expect([problem, dreamSwitch({ enabled }, { found: [problem], kept: false })]).toEqual([problem, "hold"]);
  const elsewhere = { found: ["$.memory.facts.enabled: expected boolean", "$.team.size: below minimum"], kept: false };
  expect([dreamSwitch({ enabled: true }, elsewhere), dreamSwitch({ enabled: false }, elsewhere)]).toEqual(["on", "off"]);
  expect(dreamSwitch({ enabled: true }, { ...elsewhere, kept: true })).toBe("hold");

  // While it is hidden, no new dream starts either.
  const { fake, seen, turn } = open();
  fake.setSettings("memory", { dream: { enabled: "no" } });
  await turn(long);
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(seen.jobs).toHaveLength(0);
});
