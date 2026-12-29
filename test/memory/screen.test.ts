import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { guardFile } from "../../src/memory/confine.ts";
import { repairDescription } from "../../src/memory/files.ts";
import { runTidy } from "../../src/memory/jobs.ts";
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

async function reflect(work: Work, start = "") {
  const made = world({ work });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(before);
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

test("a dream may condense a long note, but not empty one or change a protected one", async () => {
  const { repo, result } = await reflect(edits({ "reference/long.md": file("Long", "- short"), "reference/full.md": "", "reference/fixed.md": null }), "about notes");
  expect(result).toMatchObject({ outcome: "merged", paths: ["reference/long.md"], leftOut: 1 });
  expect(repo.read("reference/long.md")).toContain("- short");
  expect(repo.read("reference/full.md")).toContain("text");
  expect(repo.read("reference/fixed.md")).toContain("stays");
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

test("each attempt of a job has to show its limits anew", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  const guard = join(made.fake.home, "guard");
  const node = (code: string) => ({ command: process.execPath, args: ["-e", code] });
  const spec = join(made.fake.home, "supervise.json");
  const attempts = [node(`require("node:fs").writeFileSync(${JSON.stringify(guard)}, ""); console.error("429"); process.exit(1)`), node("")];
  writeFileSync(spec, JSON.stringify({ dir: made.fake.home, cwd: made.fake.home, attempts, deadlineAt: Date.now() + 20_000, graceMs: 100, blocked: "429", guard, env: {} }));
  execFileSync(process.execPath, [join(import.meta.dir, "../../src/memory/supervisor.mjs"), spec]);
  expect(JSON.parse(readFileSync(join(made.fake.home, "outcome.json"), "utf8"))).toMatchObject({ code: 0 });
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
