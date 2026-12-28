import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initDeep } from "../../src/initdeep/index.ts";
import { countChurn, coverage, propose, repository } from "../../src/initdeep/measure.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
beforeEach(() => {
  fake = createFake(initDeep);
  fake.hasUI = true;
  fake.mode = "tui";
});
afterEach(() => fake.dispose());

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "commit.gpgsign=false", ...args], { cwd: fake.home, encoding: "utf8", stdio: "pipe" }).trim();
function put(path: string, text = "one\n") {
  mkdirSync(join(fake.home, path, ".."), { recursive: true });
  writeFileSync(join(fake.home, path), text);
}
function commit(message = "change") {
  git("add", "-A", "--", ".", ":!.numaru");
  git("commit", "-qm", message, "--allow-empty");
  return git("rev-parse", "HEAD");
}
function snapshot(more: object = {}) {
  put(".numaru/init-deep.json", JSON.stringify({ commitSha: git("rev-parse", "HEAD"), fileCount: 1, loc: 1, timestamp: Date.now(), mode: "local", ...more }));
}
const measured = async (now?: number) => propose((await repository(fake.home))!, now);
const started = async () => {
  await fake.fire("session_start", { reason: "startup" });
  for (let i = 0; i < 40 && fake.notes.length === 0; i++) await Bun.sleep(25);
  return fake.notes.map((note) => note.message);
};
const folderOf = (path: string, files: number, lines = 1) => {
  for (let i = 0; i < files; i++) put(`${path}/f${i}.ts`, "x\n".repeat(lines));
};

test("only larger source folders down to depth three count, and a file above them covers them", async () => {
  git("init", "-q");
  folderOf("src/a", 8);
  folderOf("src/b", 1, 500);
  folderOf("src/small", 7);
  folderOf("src/x/deep", 8);
  folderOf("src/x/deep/deeper", 8);
  folderOf("node_modules/m", 9);
  symlinkSync(join(fake.home, "src/a"), join(fake.home, "linked"));
  expect(await coverage(fake.home)).toEqual({ candidates: 3, covered: 0 });
  put("src/x/AGENTS.md");
  expect(await coverage(fake.home)).toEqual({ candidates: 3, covered: 1 });
  commit();
  expect(await measured()).toMatchObject({ trigger: "coverage-gap", candidates: 3, covered: 1 });
  put("src/a/AGENTS.md");
  expect(await measured()).toBeUndefined();
  put("AGENTS.md");
  expect(await coverage(fake.home)).toEqual({ candidates: 3, covered: 3 });
});

test("thirty commits count only together with fifteen percent of the files", async () => {
  git("init", "-q");
  folderOf("src", 20, 100);
  commit();
  snapshot();
  for (let i = 0; i < 30; i++) commit(`empty ${i}`);
  expect(await measured()).toBeUndefined();
  for (const name of ["f0", "f1", "f2"]) put(`src/${name}.ts`, "x\n".repeat(99));
  commit();
  expect(await measured()).toMatchObject({ trigger: "commit-and-touch", commits: 31, touchedRatio: 0.15 });
});

test("a quarter of the lines, ninety days, or a record that cannot be used are enough alone", async () => {
  git("init", "-q");
  folderOf("src", 4, 100);
  commit();
  snapshot();
  expect(await measured(Date.now() + 89 * 86_400_000)).toBeUndefined();
  expect(await measured(Date.now() + 91 * 86_400_000)).toMatchObject({ trigger: "snapshot-age" });
  put("src/AGENTS.md", "y\n".repeat(900));
  commit();
  expect(await measured()).toBeUndefined();
  put("src/f0.ts", "z\n".repeat(100));
  commit();
  expect(await measured()).toMatchObject({ trigger: "loc-churn", churnRatio: 0.5 });
  for (const broken of [{ commitSha: "0123456789abcdef0123456789abcdef01234567" }, { commitSha: "--output=x" }, { mode: "other" }, { loc: -1 }]) {
    snapshot(broken);
    expect(await measured()).toEqual({ trigger: "snapshot-invalid" });
  }
  put(".numaru/init-deep.json", "{");
  expect(await measured()).toEqual({ trigger: "snapshot-invalid" });
});

test("a renamed file counts its changed lines once", () => {
  expect(countChurn("1\t2\t\0old.ts\0new.ts\0" + "-\t-\tpicture.png\0" + "3\t0\ta.ts\0")).toBe(6);
  git("init", "-q");
  put("old.ts", "x\n".repeat(50));
  commit();
  renameSync(join(fake.home, "old.ts"), join(fake.home, "new.ts"));
  commit();
  expect(countChurn(git("diff", "--numstat", "-z", "--find-renames", "HEAD~1", "HEAD"))).toBe(0);
});

test("it is said once, then not for seven days and not again for the same commit", async () => {
  git("init", "-q");
  folderOf("src/a", 8);
  commit();
  expect((await started())[0]).toContain("1 of 1 larger source folders");
  expect(fake.notes[0]!.message).toContain("/init-deep writes them");
  expect(fake.emitted.some((event) => event.name === "init_deep_proposed")).toBe(true);
  fake.notes.length = 0;
  commit("another");
  expect(await started()).toEqual([]);
  await fake.run("init-deep-advisor");
  expect(fake.notes.at(-1)!.message).toContain("The hint is on");
});

test("off holds for the project or everywhere, and on brings it back", async () => {
  git("init", "-q");
  folderOf("src/a", 8);
  commit();
  for (const [off, on] of [["off", "on"], ["off everywhere", "on everywhere"]] as const) {
    await fake.run("init-deep-advisor", off);
    fake.notes.length = 0;
    expect(await started()).toEqual([]);
    await fake.run("init-deep-advisor", on);
    fake.notes.length = 0;
    expect(await started()).toHaveLength(1);
    commit();
    await fake.run("init-deep-advisor", "on");
  }
  await fake.run("init-deep-advisor", "maybe");
  expect(fake.notes.at(-1)!.message).toContain("Usage");
});

test("without a terminal, a repository or a fresh start nothing is said", async () => {
  await fake.run("init-deep-advisor");
  expect(fake.notes.pop()!.message).toContain("not in a git repository");
  expect(await started()).toEqual([]);
  git("init", "-q");
  folderOf("src/a", 8);
  commit();
  fake.mode = "rpc";
  expect(await started()).toEqual([]);
  fake.mode = "tui";
  await fake.fire("session_start", { reason: "resume" });
  await Bun.sleep(500);
  expect(fake.notes).toEqual([]);
});
