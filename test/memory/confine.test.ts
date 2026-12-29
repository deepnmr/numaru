import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { confine, guardFile } from "../../src/memory/confine.ts";
import { Repo } from "../../src/memory/repo.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";
import { file } from "./support.ts";

let fake: Fake;
afterEach(() => fake.dispose());

function job(kind = "reflection") {
  let repo!: Repo;
  let message = "";
  let input = "";
  fake = createFake({
    name: "job",
    setup(api, shared) {
      repo = new Repo(shared.configRoot(), "p");
      repo.init(
        new Map([
          ["reference/a.md", file("A", "old")],
          ["reference/fixed.md", '---\ndescription: F\nread_only: "true"\n---\n'],
          ["system/boundaries.md", file("B", "x")],
          ["notes/facts/2026-01.md", file("Facts", "x")],
        ]),
      );
      message = join(repo.runtime, "message.txt");
      input = join(repo.runtime, "transcript.json");
      writeFileSync(input, "{}");
      confine(api, { NUMARU_MEMORY_INPUTS: JSON.stringify([input]), NUMARU_MEMORY_GUARD: guardFile(message), MEMORY_DIR: repo.dir, COMMIT_MESSAGE_PATH: message, NUMARU_MEMORY_BASE: repo.head()!, NUMARU_MEMORY_KIND: kind });
    },
  });
  const refusal = async (toolName: string, path?: string) => {
    const [answer] = (await fake.fire("tool_call", { toolName, toolCallId: "1", input: { path } })).filter(Boolean);
    return answer?.block ? (answer.reason ?? "") : undefined;
  };
  return { repo, message, input, refusal };
}

test("a job writes in its own copy and nowhere else, however the path is spelled", async () => {
  const { repo, message, refusal } = job();
  symlinkSync(fake.home, join(repo.dir, "out"));
  for (const path of ["reference/new.md", join(repo.dir, "deep/er/new.md"), message]) expect(await refusal("write", path)).toBeUndefined();
  for (const path of ["../x.md", "/etc/x", "out/x.md", ".git/hooks/post-commit", ".GIT/config", ".git", ".", "", "~/x", `file://${fake.home}/x`, undefined])
    expect(await refusal("write", path)).toContain("Only files under");
  for (const tool of ["bash", "powershell", "apply_patch", "task", "grep", "find", "ls"]) expect(await refusal(tool)).toContain("not a tool of this job");
  expect(existsSync(guardFile(message))).toBe(true);
});

test("a job reads its own copy and its input files, and nothing else", async () => {
  const { repo, message, input, refusal } = job();
  const outside = join(fake.home, "private.md");
  writeFileSync(outside, "x");
  writeFileSync(join(repo.runtime, "session.jsonl"), "x");
  symlinkSync(fake.home, join(repo.dir, "out"));
  symlinkSync(outside, join(repo.dir, "reference/link.md"));
  for (const path of ["reference/a.md", join(repo.dir, "reference/a.md"), input]) expect(await refusal("read", path)).toBeUndefined();
  for (const path of ["/etc/hosts", outside, "../../../private.md", "out/private.md", "reference/link.md", "~/private.md", `file://${outside}`, ".git", ".GIT/config", repo.runtime, join(repo.runtime, "session.jsonl")])
    {
      expect(await refusal("read", path)).toContain("can be read");
      for (const tool of ["list_files", "search_files"]) expect(text(await fake.call(tool, { path, words: "x" }))).toContain("can be read");
    }
  for (const path of [undefined, ""]) expect(await refusal("read", path)).toContain("can be read");
  // The engine would look for "Shot 1 AM.md" under the name with a narrow space, here a link that leads out.
  symlinkSync(outside, join(repo.dir, "reference/Shot 1\u202fAM.md"));
  for (const tool of ["read", "edit"]) expect(await refusal(tool, "reference/Shot 1 AM.md")).toContain("does not exist");
  expect(await refusal("read", message)).toContain("does not exist");
  writeFileSync(message, "feat");
  expect(await refusal("read", message)).toBeUndefined();
});

test("a job lists and searches its copy and its input, without links and the folder of git", async () => {
  const { repo, input } = job();
  symlinkSync(fake.home, join(repo.dir, "out"));
  writeFileSync(input, `${"y".repeat(900)}Needle${"z".repeat(900)}\n`);
  const call = async (tool: string, args: Record<string, unknown>) => text(await fake.call(tool, args));
  expect((await call("list_files", {})).split("\n").map((line) => line.split(" ")[0])).toEqual(["notes/facts/2026-01.md", "reference/a.md", "reference/fixed.md", "system/boundaries.md"]);
  expect(await call("list_files", { path: "system" })).toMatch(/^system\/boundaries\.md \(\d+ bytes\)$/);
  expect(await call("search_files", { words: "OLD | nowhere" })).toBe("reference/a.md:4: old");
  expect(await call("search_files", { words: "a.c" })).toBe("Nothing found.");
  const hit = await call("search_files", { words: "needle", path: input });
  expect([hit.startsWith(`${realpathSync(input)}:1: `), hit.includes("Needle"), hit.length < realpathSync(input).length + 310]).toEqual([true, true, true]);
  writeFileSync(join(repo.dir, "reference/many.md"), "same\n".repeat(250));
  const many = (await call("search_files", { words: "same" })).split("\n");
  expect([many.length, many.at(-1)]).toEqual([201, "50 more lines; use rarer words or name a file."]);
  expect((await fake.call("search_files", { words: " | " })).isError).toBe(true);
});

test("existing notes are edited, not written anew; protected ones stay", async () => {
  const { refusal } = job();
  expect(await refusal("write", "reference/a.md")).toContain("exists already");
  expect(await refusal("edit", "reference/a.md")).toBeUndefined();
  expect(await refusal("edit", "reference/fixed.md")).toContain("read_only");
  expect(await refusal("edit", "notes/facts/2026-01.md")).toContain("only the extraction of facts");
  expect(await refusal("write", "Notes/Facts/2026-02.md")).toContain("only the extraction of facts");
  expect(text(await fake.call("delete_file", { path: "system/boundaries.md" }))).toContain("belongs to the person");
  fake.dispose();
  expect(await job("dream").refusal("edit", "notes/facts/2026-01.md")).toBeUndefined();
});

test("changes can be taken back and files deleted, inside the copy only", async () => {
  const { repo } = job();
  const a = join(repo.dir, "reference/a.md");
  const before = readFileSync(a, "utf8");
  writeFileSync(a, "changed");
  expect(text(await fake.call("revert_file", { path: a }))).toContain("again what it was");
  expect(readFileSync(a, "utf8")).toBe(before);
  expect(text(await fake.call("delete_file", { path: "reference/a.md" }))).toBe("Deleted reference/a.md.");
  expect(existsSync(a)).toBe(false);
  await fake.call("revert_file", { path: "reference/a.md" });
  expect(readFileSync(a, "utf8")).toBe(before);
  mkdirSync(join(repo.dir, "notes"), { recursive: true });
  writeFileSync(join(repo.dir, "notes/new.md"), "x");
  expect(text(await fake.call("revert_file", { path: "notes/new.md" }))).toContain("Removed notes/new.md");
  for (const [tool, path] of [["delete_file", "reference/fixed.md"], ["delete_file", "../../runtime/x"], ["revert_file", ".git/config"], ["delete_file", "notes/none.md"]] as const)
    expect((await fake.call(tool, { path })).isError).toBe(true);
  expect(existsSync(join(repo.dir, ".git/config"))).toBe(true);
});
