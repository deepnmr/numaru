import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { confine } from "../../src/memory/confine.ts";
import { Repo } from "../../src/memory/repo.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";
import { file } from "./support.ts";

let fake: Fake;
afterEach(() => fake.dispose());

function job(kind = "reflection") {
  let repo!: Repo;
  let message = "";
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
      confine(api, { MEMORY_DIR: repo.dir, COMMIT_MESSAGE_PATH: message, NUMARU_MEMORY_BASE: repo.head()!, NUMARU_MEMORY_KIND: kind });
    },
  });
  const refusal = async (toolName: string, path?: string) => {
    const [answer] = (await fake.fire("tool_call", { toolName, toolCallId: "1", input: { path } })).filter(Boolean);
    return answer?.block ? (answer.reason ?? "") : undefined;
  };
  return { repo, message, refusal };
}

test("a job writes in its own copy and nowhere else, however the path is spelled", async () => {
  const { repo, message, refusal } = job();
  symlinkSync(fake.home, join(repo.dir, "out"));
  for (const path of ["reference/new.md", join(repo.dir, "deep/er/new.md"), message]) expect(await refusal("write", path)).toBeUndefined();
  for (const path of ["../x.md", "/etc/x", "out/x.md", ".git/hooks/post-commit", ".GIT/config", ".git", ".", "", "~/x", `file://${fake.home}/x`, undefined])
    expect(await refusal("write", path)).toContain("Only files under");
  for (const tool of ["bash", "powershell", "apply_patch", "task"]) expect(await refusal(tool)).toContain("not a tool of this job");
  expect(await refusal("read", "/etc/hosts")).toBeUndefined();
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
