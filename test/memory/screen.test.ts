import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardFile, showLimits } from "../../src/memory/confine.ts";
import { repairDescription } from "../../src/memory/files.ts";
import { runTidy } from "../../src/memory/jobs.ts";
import { git, Repo } from "../../src/memory/repo.ts";
import { commitEdits, screen, type Kind } from "../../src/memory/screen.ts";
import { Schedule } from "../../src/memory/schedule.ts";
import { file, world, type Work } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());

const long = Array.from({ length: 200 }, (_, i) => `- line ${i}`).join("\n");
const secret = ["gh", "p_", "a".repeat(36)].join("");
const before = new Map([
  ["reference/long.md", file("Long", long)],
  ["reference/fixed.md", "---\ndescription: Fixed\nread_only: true\n---\nstays"],
  ["reference/old.md", file("Old", "to move\nsecond line\nthird line")],
  ["reference/full.md", file("Full", "text")],
  ["notes/facts/2026-01.md", file("Facts", "- [2026-01-01] a")],
]);
/** The folder of numaru above a worktree in `memory/agents/<id>/runtime/worktrees/`. */
const fakeRoot = (worktree: string) => join(worktree, "../../../../../..");
type Files = Record<string, string | null>;
const put = (dir: string, files: Files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    if (text === null) rmSync(join(dir, path));
    else writeFileSync(join(dir, path), text);
  }
};
const edits =
  (files: Files, message = ""): Work =>
  (spec) => {
    put(spec.worktree, files);
    if (message) put(dirname(spec.message), { "commit-message.txt": message });
    return { report: "Summary: Done." };
  };

async function reflect(work: Work, start = "", base = before) {
  const made = world({ work });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(base);
  await made.turn("one");
  if (start) await made.fake.run("dream", start);
  else await made.turn("two");
  await made.end();
  const dir = join(made.repo.runtime, "reflection", "results");
  const result = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")) as { outcome: string; detail?: string; leftOut?: number; paths: string[]; reason?: string };
  return { ...made, result };
}

test("the edits of a job are committed for it, with its message and without trailers it may not write", async () => {
  const { repo, result, seen } = await reflect(edits({ "reference/new.md": file("New", "x"), "reference/old.md": null }, "feat(reflection): learn\n\nbody\nNumaru-Facts-Batch: forged"));
  expect(result).toMatchObject({ outcome: "merged", paths: ["reference/new.md", "reference/old.md"] });
  const [own] = repo.log("HEAD^2", ["-1"]);
  expect(own).toMatchObject({ subject: "feat(reflection): learn", trailers: { "Numaru-Writer": "reflection" } });
  expect(own!.trailers["Numaru-Facts-Batch"]).toBeUndefined();
  expect(repo.read("reference/old.md")).toBeUndefined();
  expect(existsSync(seen.jobs[0]!.message)).toBe(false);
  expect(seen.jobs[0]!.task).toContain(`MEMORY_DIR=${seen.jobs[0]!.worktree}\n`);
  expect(seen.jobs[0]!.task).toContain(`COMMIT_MESSAGE_PATH=${seen.jobs[0]!.message}\n`);
});

test("a file that breaks a rule goes back to what it was, and the sound ones are kept", async () => {
  const { repo, result, fake } = await reflect(
    edits({
      "reference/good.md": file("Good", "kept"),
      "reference/bad.md": "no header",
      "reference/long.md": file("Long", "- one new line"),
      "reference/fixed.md": "---\ndescription: Fixed\n---\nchanged",
      "notes/key.md": `x ${secret}`,
      "notes/facts/2026-01.md": file("Facts", "- [2026-01-01] a\n- made up"),
    }),
  );
  expect(result).toMatchObject({ outcome: "merged", paths: ["reference/good.md"], leftOut: 5 });
  for (const said of ["reference/bad.md (invalid front matter", "reference/long.md (the change would lose 200 of 202 lines", "reference/fixed.md (the note is marked read_only", "notes/key.md (it holds something", "notes/facts/2026-01.md (only"])
    expect(result.detail).toContain(said);
  for (const path of ["reference/long.md", "reference/fixed.md", "notes/facts/2026-01.md"]) expect(repo.read(path)).toBe(before.get(path));
  expect(repo.read("reference/good.md")).toContain("kept");
  expect(repo.read("notes/key.md")).toBeUndefined();
  expect(repo.run(["log", "-p", "--all"]).stdout).not.toContain(secret);
  expect(repo.status()).toEqual([]);
  expect(fake.notes.at(-1)!.message).toContain("5 left out, see /sleeptime");
});

test("a run whose every change was refused counts neither as a success nor as a failure, and says so", async () => {
  const { repo, result, fake } = await reflect(edits({ "reference/bad.md": "no header" }));
  expect(result).toMatchObject({ outcome: "no_changes", leftOut: 1 });
  expect(fake.notes.at(-1)!.message).toContain("Kept nothing from the last reflection");
  const schedule = new Schedule(repo);
  const trigger = { stepCount: 2, onCompaction: true };
  const run = () => {
    const reserved = schedule.reserve({ trigger: "manual", parts: [] });
    return reserved.status === "active" ? reserved.run.id : "";
  };
  schedule.complete(run(), "failed", { reason: "x", detail: "", retryable: true }, trigger);
  schedule.complete(run(), "no_changes", undefined, trigger, undefined, true);
  expect(schedule.state().park.streak).toBe(1);
  schedule.complete(run(), "no_changes", undefined, trigger);
  expect(schedule.state().park.streak).toBe(0);
});

test("a dream that condenses, empties or removes a note gets it back, whatever folder it lies in", async () => {
  const base = new Map([...before, ["skills/old/SKILL.md", "---\nname: old\ndescription: Old\n---\n1. Do it"]]);
  const { repo, result } = await reflect(
    edits({
      "reference/long.md": file("Long", "- short"),
      "reference/full.md": "",
      "reference/fixed.md": null,
      "notes/facts/2026-01.md": null,
      "ARCHIVE.md": "January: a",
      "skills/old/SKILL.md": null,
      "reference/old.md": file("Old", "to move\nsecond line\nthird line\nand one more"),
    }),
    "about notes",
    base,
  );
  expect(result).toMatchObject({ outcome: "merged", leftOut: 5 });
  expect(repo.read("ARCHIVE.md")).toBeUndefined();
  expect(result.detail).toContain("ARCHIVE.md (notes of this dream were put back, and this new one holds no line of an old note)");
  for (const path of ["reference/long.md", "reference/full.md", "reference/fixed.md", "notes/facts/2026-01.md", "skills/old/SKILL.md"]) expect(repo.read(path)).toBe(base.get(path));
  expect(result.detail).toContain("reference/long.md (200 of 200 lines would be gone from the memory");
  expect(repo.read("reference/old.md")).toContain("and one more");
});

test("a dream may move lines, follow a note that moved and add to a line's state, but a note that lost a line goes back", async () => {
  const base = new Map([
    ...before,
    ["system/cut.md", file("Cut", "- first\n- second\n- third")],
    ["system/gone.md", file("Gone", "- only here")],
    ["system/moved.md", file("Moved", "## Part\n- one\n- two")],
    ["system/whole.md", file("Whole", "- whole")],
    ["system/marked.md", file("Marked", "- see [[reference/old.md]] and [it](../reference/old.md)\n- [2026-01-01] seen <!-- src: m1; status: observed -->")],
    ["people/kim/card.md", file("Kim", "IDENTITY: Kim\nATTRIBUTE: likes tea")],
  ]);
  const { repo, result } = await reflect(
    edits({
      "system/cut.md": file("Cut", "- first, second and third"),
      "system/gone.md": null,
      "system/moved.md": file("Moved", "See [[reference/part.md]]."),
      "reference/part.md": file("Part", "## Part\n- one\n- two"),
      "system/whole.md": null,
      "reference/whole.md": file("Whole, moved", "- whole"),
      "reference/old.md": null,
      "reference/new.md": before.get("reference/old.md")!,
      "system/marked.md": file("Marked", "- see [[reference/new.md]] and [it](../reference/new.md)\n- [2026-01-01] seen <!-- src: m1; status: disconfirmed -->"),
      "people/kim/card.md": file("Kim", "IDENTITY: Kim"),
    }),
    "about notes",
    base,
  );
  expect(result).toMatchObject({ outcome: "merged", leftOut: 3 });
  expect(result.detail).toContain("system/cut.md (3 of 3 lines would be gone from the memory");
  expect(result.detail).toContain("people/kim/card.md (1 of 2 lines would be gone from what is kept about this person");
  for (const path of ["system/cut.md", "system/gone.md", "people/kim/card.md"]) expect(repo.read(path)).toBe(base.get(path));
  expect(result.paths).toEqual(["reference/new.md", "reference/old.md", "reference/part.md", "reference/whole.md", "system/marked.md", "system/moved.md", "system/whole.md"]);
});

test("a fact moved word for word into ARCHIVE.md lets its month go, and links to it may follow", async () => {
  const base = new Map([...before, ["notes/hub.md", "- months: [[notes/facts/2026-01.md]]"]]);
  const { repo, result } = await reflect(
    edits({ "notes/facts/2026-01.md": null, "ARCHIVE.md": "## notes/facts/2026-01.md\n- [2026-01-01] a", "notes/hub.md": "- months: [[ARCHIVE.md]]" }),
    "about notes",
    base,
  );
  expect(result.leftOut).toBeUndefined();
  expect(repo.read("notes/facts/2026-01.md")).toBeUndefined();
  expect(result.paths).toEqual(["ARCHIVE.md", "notes/facts/2026-01.md", "notes/hub.md"]);
});

test("a line whose new place is refused, or one of whose two copies goes, is not let go", async () => {
  const base = new Map([...before, ["system/a.md", file("A", "- kept\n- moves")], ["notes/b.md", "- twin\n- b"], ["notes/c.md", "- twin\n- c"], ["notes/d.md", "- same\n- same"]]);
  const { repo, result } = await reflect(
    edits({ "system/a.md": file("A", "- kept"), "reference/bad.md": "no header\n- moves", "notes/b.md": "- b", "notes/d.md": "- same", "reference/full.md": file("Full", "text\nmore") }),
    "about notes",
    base,
  );
  for (const path of ["system/a.md", "notes/b.md", "notes/d.md"]) expect(repo.read(path)).toBe(base.get(path));
  expect(repo.read("reference/bad.md")).toBeUndefined();
  expect(result).toMatchObject({ outcome: "merged", leftOut: 4 });
});

test("a reflection cannot take away a file that a read-only note links to", async () => {
  const base = new Map([...before, ["reference/fixed.md", "---\ndescription: Fixed\nread_only: true\n---\nsee [[reference/old.md]]"]]);
  const { repo, result } = await reflect(edits({ "reference/old.md": null, "reference/full.md": null }), "", base);
  expect(result).toMatchObject({ outcome: "merged", paths: ["reference/full.md"], leftOut: 1 });
  expect(result.detail).toContain("reference/old.md (reference/fixed.md stays as it was and links to this file)");
  expect(repo.read("reference/old.md")).toBe(base.get("reference/old.md"));
});

test("lines that were moved to another note are not lost, and a refused move leaves the note where it was", async () => {
  const lines = long.split("\n");
  const split = await reflect(edits({ "reference/long.md": file("Long", lines.slice(0, 5).join("\n")), "reference/rest.md": file("Rest", lines.slice(5).join("\n")) }));
  expect(split.result).toMatchObject({ outcome: "merged", paths: ["reference/long.md", "reference/rest.md"] });
  expect(split.result.leftOut).toBeUndefined();
  split.fake.dispose();
  const moved = await reflect(edits({ "reference/old.md": null, "reference/moved.md": "---\nkind: x\n---\nto move\nsecond line\nthird line", "reference/ok.md": file("Ok", "x") }));
  expect(moved.result).toMatchObject({ outcome: "merged", paths: ["reference/ok.md"] });
  expect(moved.repo.read("reference/old.md")).toContain("to move");
});

test("a secret in an earlier commit of the job never reaches the history", async () => {
  const { repo, result } = await reflect((spec, git) => {
    for (const files of [{ "notes/a.md": secret, "notes/b.md": "fine" }, { "notes/a.md": "clean" }]) {
      put(spec.worktree, files);
      git("add", "-A");
      git("commit", "-q", "--no-verify", "-m", "step");
    }
    return {};
  });
  expect(result).toMatchObject({ outcome: "merged", paths: ["notes/a.md", "notes/b.md"] });
  expect(repo.read("notes/a.md")).toBe("clean");
  expect(repo.run(["log", "-p", "HEAD"]).stdout).not.toContain(secret);
});

/** A worktree as a job gets it, for checks without the job around them. */
function branch(files: Files, base = before) {
  const made = world();
  dispose = () => made.fake.dispose();
  const { repo } = made;
  repo.init(base);
  const from = repo.head()!;
  const worktree = join(repo.runtime, "worktrees", "1-run-1");
  repo.run(["worktree", "add", "--quiet", "-b", "memory/1-run-1", worktree, from]);
  const take = (kind: Kind = "reflection") => {
    commitEdits(worktree, kind, join(repo.runtime, "none"));
    return screen(repo, worktree, from, git(worktree, ["rev-parse", "HEAD"]).stdout.trim(), kind);
  };
  put(worktree, files);
  return { repo, from, worktree, take };
}

test("what was left out is known again when the check of the branch is repeated", () => {
  const { repo, from, worktree, take } = branch({ "reference/bad.md": "no header", "reference/good.md": file("Good", "x") });
  // Left by a check that was killed.
  writeFileSync(`${worktree}.index.lock`, "");
  const first = take();
  expect(first).toMatchObject({ paths: ["reference/good.md"], leftOut: [{ path: "reference/bad.md" }] });
  expect(git(worktree, ["status", "--porcelain"]).stdout).toBe("");
  expect(readdirSync(dirname(worktree))).toEqual(["1-run-1"]);
  expect(take()).toEqual(first);
  expect(repo.run(["rev-list", "--count", `${from}..memory/1-run-1`]).stdout.trim()).toBe("1");
});

test("a branch of which nothing may stay keeps a commit that says so", () => {
  const { repo, from, take } = branch({ "reference/bad.md": "no header", [`notes/${secret}.md`]: "x" });
  const first = take();
  if ("refused" in first) throw new Error(first.refused);
  expect(first).toMatchObject({ paths: [] });
  expect(first.leftOut).toHaveLength(2);
  expect(first.tip).not.toBe(from);
  expect(repo.run(["diff", "--name-only", from, first.tip]).stdout).toBe("");
  expect(repo.run(["log", "--format=%B", `${from}..${first.tip}`]).stdout).not.toContain(secret);
  expect(take()).toEqual(first);
});

test("a check that was cut off before the folder followed the branch lets nothing back in", () => {
  const { worktree, take } = branch({ "reference/bad.md": "no header", "reference/good.md": file("Good", "x") });
  const first = take();
  // The branch is at the finished commit, the folder still holds what the job wrote.
  put(worktree, { "reference/bad.md": file("Bad", "a header now, refused all the same") });
  const again = take();
  expect(again).toMatchObject({ paths: ["reference/good.md"], leftOut: (first as { leftOut: unknown[] }).leftOut });
  expect(existsSync(join(worktree, "reference/bad.md"))).toBe(false);
});

test("a stop before the finished commit leaves the branch as the job made it", () => {
  const { repo, worktree, take } = branch({ "reference/bad.md": "no header", "reference/good.md": file("Good", "x") });
  commitEdits(worktree, "reflection", join(repo.runtime, "none"));
  const made = git(worktree, ["rev-parse", "HEAD"]).stdout.trim();
  // A folder in the place of the index makes the first step fail.
  mkdirSync(`${worktree}.index.lock`);
  expect(() => take()).toThrow();
  expect(git(worktree, ["rev-parse", "HEAD"]).stdout.trim()).toBe(made);
  expect(git(worktree, ["status", "--porcelain"]).stdout).toBe("");
  rmSync(`${worktree}.index.lock`, { recursive: true });
  expect(take()).toMatchObject({ paths: ["reference/good.md"], leftOut: [{ path: "reference/bad.md" }] });
});

test("a file goes back also when the job put a folder in its place, and keeps its mode", () => {
  const { repo, worktree, take } = branch({ "reference/old.md": null, "reference/full.md": file("Full", "text\nmore") });
  put(worktree, { "reference/old.md/part.md": "no header" });
  const taken = take("dream") as { tip: string; paths: string[] };
  expect(taken.paths).toEqual(["reference/full.md"]);
  expect(repo.show(taken.tip, "reference/old.md")).toBe(before.get("reference/old.md"));
  expect(repo.run(["ls-tree", taken.tip, "reference/old.md"]).stdout).toStartWith("100644 blob");
});

test("a job that is taken up again after its check was cut off still tells what was left out", async () => {
  const { result, fake } = await reflect((spec) => {
    put(spec.worktree, { "reference/bad.md": "no header" });
    commitEdits(spec.worktree, "reflection", spec.message);
    const repo = new Repo(fakeRoot(spec.worktree), spec.env.AGENT_ID!);
    screen(repo, spec.worktree, spec.base, git(spec.worktree, ["rev-parse", "HEAD"]).stdout.trim(), "reflection");
    return {};
  });
  expect(result).toMatchObject({ outcome: "no_changes", leftOut: 1 });
  expect(result.detail).toContain("reference/bad.md (invalid front matter");
  expect(fake.notes.at(-1)!.message).toContain("Kept nothing from the last reflection");
});

test("a check asks git as often for many notes as for one", () => {
  const notes = (count: number, more = "") => Object.fromEntries(Array.from({ length: count }, (_, i) => [`reference/n${i}.md`, file(`N${i}`, `- line ${i}${more}`)]));
  const asked = (count: number, kind: Kind, bad: number) => {
    const { repo, take } = branch({ ...notes(count, "\n- more"), ...Object.fromEntries(Object.entries(notes(bad)).map(([path]) => [path, "no header"])) }, new Map(Object.entries(notes(count))));
    let calls = 0;
    const run = repo.run.bind(repo);
    repo.run = (args, options) => (calls++, run(args, options));
    const taken = take(kind) as { paths: string[]; leftOut: unknown[] };
    expect([taken.paths.length, taken.leftOut.length]).toEqual([count - bad, bad]);
    dispose();
    return calls;
  };
  for (const kind of ["reflection", "dream"] as const) {
    expect(asked(36, kind, 0)).toBe(asked(2, kind, 0));
    expect(asked(36, kind, 0)).toBeLessThanOrEqual(8);
    expect(asked(36, kind, 12)).toBe(asked(3, kind, 1));
  }
});

test("a file that is not text does not hide the secret in the next one", () => {
  const { repo, worktree, take } = branch({ "reference/good.md": file("Good", "x") });
  writeFileSync(join(worktree, "reference/a.bin"), Buffer.from(Array.from({ length: 300 }, () => 0xff)));
  put(worktree, { "reference/b.md": file("B", `x ${secret}`) });
  const taken = take() as { tip: string; paths: string[] };
  expect(taken).toMatchObject({ paths: ["reference/a.bin", "reference/good.md"], leftOut: [{ path: "reference/b.md" }] });
  expect([...repo.texts(taken.tip, ["reference/a.bin", "reference/good.md"])]).toEqual([["reference/a.bin", "\ufffd".repeat(300)], ["reference/good.md", file("Good", "x")]]);
});

test("names of files are never patterns", async () => {
  const { repo, result } = await reflect(edits({ "reference/*.md": "no header", "reference/good.md": file("Good", "x") }));
  expect(result).toMatchObject({ outcome: "merged", paths: ["reference/good.md"], leftOut: 1 });
  for (const path of ["reference/long.md", "reference/old.md"]) expect(repo.read(path)).toBe(before.get(path));
});

test("a description that is too long or lacks its quotes is repaired, other headers stay as they are", async () => {
  expect(repairDescription("---\ndescription: a: b\n---\nx")).toBe('---\ndescription: "a: b"\n---\nx');
  const cut = repairDescription(`---\ndescription: ${"word ".repeat(300)}\nkind: x\n---\ny`);
  expect(cut).toMatch(/word…\nkind: x\n---\ny$/);
  expect(cut.split("\n")[1]!.length).toBeLessThanOrEqual(1024 + "description: ".length);
  for (const same of ["---\ndescription: plain\n---\n", '---\ndescription: "a: b"\n---\n', "---\ndescription: |\n  x\n---\n", "---\ndescription: a: b\ndescription: c\n---\n", "none"]) expect(repairDescription(same)).toBe(same);
  const { repo, result } = await reflect(edits({ "reference/new.md": "---\ndescription: Rule: ask first\n---\nx" }));
  expect(result.leftOut).toBeUndefined();
  expect(repo.read("reference/new.md")).toContain('description: "Rule: ask first"');
});

test("a job whose work cannot be taken ends as failed instead of blocking the next ones", async () => {
  const { repo, result } = await reflect((spec) => (rmSync(join(spec.worktree, ".git")), {}));
  expect(result).toMatchObject({ outcome: "failed", reason: "take" });
  expect(new Schedule(repo).state().active).toBeUndefined();
});

test("nothing is kept of a job that ran without its limits", async () => {
  const { repo, result } = await reflect((spec) => (put(spec.worktree, { "reference/new.md": file("New", "x") }), rmSync(guardFile(spec.message)), {}));
  expect(result).toMatchObject({ outcome: "failed", reason: "unlimited", paths: [] });
  expect(repo.read("reference/new.md")).toBeUndefined();
});

test("a job without its limits cannot write their proof itself, also when it knows the value", async () => {
  const forged = await reflect((spec) => {
    const guard = guardFile(spec.message);
    const proof = readFileSync(guard, "utf8");
    rmSync(guard);
    // What the engine's write tool makes under the umask of the supervisor.
    writeFileSync(guard, proof, { mode: 0o600 });
    put(spec.worktree, { "reference/new.md": file("New", "x") });
    return {};
  });
  expect(forged.result).toMatchObject({ outcome: "failed", reason: "unlimited", paths: [] });
  dispose();
  const other = await reflect((spec) => {
    const guard = guardFile(spec.message);
    rmSync(guard);
    showLimits(guard, "proof-of-another-attempt");
    put(spec.worktree, { "reference/new.md": file("New", "x") });
    return {};
  });
  expect(other.result).toMatchObject({ outcome: "failed", reason: "unlimited" });
});

test("an outcome left under the same id by an earlier run is not taken for the run at work", async () => {
  const made = world({
    work: (spec) => {
      put(spec.worktree, { "reference/half.md": file("Half", "x") });
      writeFileSync(join(spec.dir, "outcome.json"), JSON.stringify({ code: 0, signal: null, timedOut: false, proof: "old", worktree: "/elsewhere" }));
      return {};
    },
  });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(before);
  await made.turn("one");
  await made.turn("two");
  await made.fake.fire("session_start", { reason: "startup" });
  await made.fake.fire("session_start", { reason: "startup" });
  await made.turn("three");
  const results = join(made.repo.runtime, "reflection", "results");
  expect(existsSync(results) ? readdirSync(results) : []).toEqual([]);
  expect(new Schedule(made.repo).state().active?.id).toBe("run-1");
  await made.end();
  expect(JSON.parse(readFileSync(join(results, "run-1.json"), "utf8"))).toMatchObject({ outcome: "merged", paths: ["reference/half.md"] });
});

test("a lost count does not give a new run the id of an earlier one", () => {
  const made = world();
  dispose = () => made.fake.dispose();
  made.repo.init(before);
  const schedule = new Schedule(made.repo);
  mkdirSync(join(schedule.dir, "runs", "run-7"), { recursive: true });
  writeFileSync(join(schedule.dir, "runs", "run-7", "final.json"), "{}");
  expect(schedule.reserve({ trigger: "manual", parts: [] })).toMatchObject({ status: "active", run: { id: "run-8" } });
});

test("each attempt of a job has to show its limits anew", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  const guard = join(made.fake.home, "guard");
  const node = (code: string) => ({ command: process.execPath, args: ["-e", code] });
  const spec = join(made.fake.home, "supervise.json");
  const seenProofs = join(made.fake.home, "proofs");
  const note = `require("node:fs").appendFileSync(${JSON.stringify(seenProofs)}, process.env.NUMARU_MEMORY_PROOF + "\\n");`;
  const attempts = [node(`${note} require("node:fs").writeFileSync(${JSON.stringify(guard)}, ""); console.error("429"); process.exit(1)`), node(note)];
  writeFileSync(spec, JSON.stringify({ dir: made.fake.home, cwd: made.fake.home, attempts, deadlineAt: Date.now() + 20_000, graceMs: 100, blocked: "429", guard, env: {} }));
  execFileSync(process.execPath, [join(import.meta.dir, "../../src/memory/supervisor.mjs"), spec]);
  const proofs = readFileSync(seenProofs, "utf8").trim().split("\n");
  expect(proofs).toHaveLength(2);
  expect(proofs[0]).not.toBe(proofs[1]);
  expect(JSON.parse(readFileSync(join(made.fake.home, "outcome.json"), "utf8"))).toMatchObject({ code: 0, proof: proofs[1], worktree: made.fake.home });
  expect(existsSync(guard)).toBe(false);
});

test("long texts of a conversation are laid out in lines that can be read in parts", async () => {
  let text: unknown;
  const made = world({ work: (spec) => ((text = JSON.parse(readFileSync(spec.env.TRANSCRIPT_PATH!, "utf8")).conversations[0].rows[0].text), {}) });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 1 } } });
  await made.turn(`${"x".repeat(9000)}\nend`);
  expect((text as string[]).map((part) => part.length)).toEqual([4000, 4000, 1000, 3]);
});

test("the process of a job gets no credentials for repositories and may not write to the git folder", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  const dir = join(made.fake.home, "run");
  const worktree = join(made.fake.home, "tree");
  for (const path of [dir, worktree]) mkdirSync(path);
  const entry = join(made.fake.home, "nmr");
  writeFileSync(entry, `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "tmp", "seen.json"))}, JSON.stringify({ env: process.env, args: process.argv }))`);
  chmodSync(entry, 0o700);
  const { argv } = process;
  const saved = { ...process.env };
  process.argv = [argv[0]!, entry];
  Object.assign(process.env, { GH_TOKEN: "x", GIT_DIR: "/elsewhere", SSH_AUTH_SOCK: "/s", SOME_API_KEY: "model" });
  try {
    const started = runTidy({ dir, worktree, kind: "reflection", base: "abc", message: join(dir, "tmp", "commit-message.txt"), inputs: ["/in.json"], agentDir: made.fake.home, persona: "p", task: "t", models: [], env: { MEMORY_DIR: worktree }, deadlineAt: Date.now() + 20_000, sandbox: "off", hidden: [], memories: join(made.fake.home, "memory") });
    await started.ended;
  } finally {
    process.argv = argv;
    for (const name of ["GH_TOKEN", "GIT_DIR", "SSH_AUTH_SOCK", "SOME_API_KEY"]) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
  const { env, args } = JSON.parse(readFileSync(join(dir, "tmp", "seen.json"), "utf8")) as { env: Record<string, string>; args: string[] };
  expect([env.GH_TOKEN, env.GIT_DIR, env.SSH_AUTH_SOCK]).toEqual([undefined, undefined, undefined] as never);
  expect(env).toMatchObject({ SOME_API_KEY: "model", NUMARU_MEMORY_BASE: "abc", NUMARU_MEMORY_KIND: "reflection", MEMORY_DIR: worktree, NUMARU_MEMORY_INPUTS: '["/in.json"]', NUMARU_MEMORY_GUARD: guardFile(join(dir, "tmp", "commit-message.txt")) });
  expect(args[args.indexOf("--tools") + 1]).toBe("read,edit,write,list_files,search_files,revert_file,delete_file");
  // Extensions of the person could replace read; only the layers load.
  expect(args.slice(args.indexOf("--no-extensions"), args.indexOf("--no-extensions") + 3)).toEqual(["--no-extensions", "--extension", "builtin:layers"]);
});

test("when the memory has changes nobody committed, the checked branch waits and only its merge is tried again", async () => {
  const made = world({ work: (spec) => (put(spec.worktree, { "reference/new.md": file("New", "x") }), {}) });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(before);
  await made.turn("one");
  await made.turn("two");
  writeFileSync(join(made.repo.dir, "reference", "by-hand.md"), file("By hand", "y"));
  await made.end();
  const results = join(made.repo.runtime, "reflection", "results");
  const ledgerFile = join(made.repo.runtime, "reflection", "runs", "run-1", "ledger.json");
  expect(existsSync(results) ? readdirSync(results) : []).toEqual([]);
  expect(new Schedule(made.repo).state().active?.id).toBe("run-1");
  const { held } = JSON.parse(readFileSync(ledgerFile, "utf8"));
  expect(held).toMatchObject({ paths: ["reference/new.md"] });
  expect(made.fake.notes.filter(({ message }) => message.includes("waits, because the memory has changes nobody committed"))).toHaveLength(1);
  await made.fake.fire("session_start", { reason: "startup" });
  await made.turn("three");
  expect(made.fake.notes.filter(({ message }) => message.includes("waits, because"))).toHaveLength(1);
  expect(JSON.parse(readFileSync(ledgerFile, "utf8")).held).toEqual(held);
  // The worktree is no longer needed: the merge takes the branch that was checked.
  rmSync(JSON.parse(readFileSync(ledgerFile, "utf8")).worktree, { recursive: true, force: true });
  rmSync(join(made.repo.dir, "reference", "by-hand.md"));
  await made.fake.fire("session_start", { reason: "startup" });
  await made.turn("four");
  expect(JSON.parse(readFileSync(join(results, "run-1.json"), "utf8"))).toMatchObject({ outcome: "merged", paths: ["reference/new.md"] });
  expect(made.repo.run(["rev-parse", "HEAD^2"]).stdout.trim()).toBe(held.tip);
});

test("a branch that waited longer than its time fails as parent_dirty", async () => {
  const made = world({ work: (spec) => (put(spec.worktree, { "reference/new.md": file("New", "x") }), {}) });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(before);
  await made.turn("one");
  await made.turn("two");
  writeFileSync(join(made.repo.dir, "reference", "by-hand.md"), file("By hand", "y"));
  await made.end();
  const ledgerFile = join(made.repo.runtime, "reflection", "runs", "run-1", "ledger.json");
  const ledger = JSON.parse(readFileSync(ledgerFile, "utf8"));
  writeFileSync(ledgerFile, JSON.stringify({ ...ledger, held: { ...ledger.held, since: Date.now() - 16 * 60_000 } }));
  await made.fake.fire("session_start", { reason: "startup" });
  await made.turn("three");
  const results = join(made.repo.runtime, "reflection", "results");
  expect(JSON.parse(readFileSync(join(results, "run-1.json"), "utf8"))).toMatchObject({ outcome: "parent_dirty" });
  expect(new Schedule(made.repo).state().active).toBeUndefined();
});
