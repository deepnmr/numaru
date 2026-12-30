import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, removeWorktree } from "../../src/delegate/worktree.ts";
import { fixture, initRepo } from "./support.ts";
import type { TaskOutcome } from "../../src/services.ts";
import { text } from "../support/fake-api.ts";

test("a message to a finished task in its own worktree says to read, merge and start anew", async () => {
  const fake = fixture();
  const state = mkdtempSync(join(tmpdir(), "numaru-state-"));
  try {
    initRepo(fake.home);
    fake.shared.configRoot = () => state;
    const [outcome] = (await fake.call("task", { tasks: [{ prompt: "work", isolated: true }] })).details as TaskOutcome[];
    const answer = await fake.call("task_send", { id: outcome?.id, text: "more" });
    expect(answer.isError).toBe(true);
    expect(answer.details).toMatchObject({ code: "isolated_not_revivable", state: "completed" });
    for (const step of ["task_output", "task_merge", "start a new task"]) expect(text(answer)).toContain(step);
  } finally {
    rmSync(state, { recursive: true, force: true });
    fake.dispose();
  }
});

test("isolated child uses a private worktree and reports branch while parent stays clean", async () => {
  const fake = fixture();
  const state = mkdtempSync(join(tmpdir(), "numaru-state-"));
  try {
    initRepo(fake.home);
    // The real engine state directory is outside a project. Mirror that boundary here.
    fake.shared.configRoot = () => state;
    fake.childScript = (options) => {
      writeFileSync(join(options.cwd ?? "", "file.txt"), "child\n");
      return "done";
    };
    const result = (
      await fake.call("task", { tasks: [{ prompt: "work", isolated: true }] })
    ).details as TaskOutcome[];
    const worktree = result[0]?.worktree;
    expect(worktree?.branch).toBe(`numaru/task-${result[0]?.id}`);
    expect(worktree?.path).toBe(fake.children[0]?.options.cwd);
    expect(git(fake.home, ["status", "--porcelain"])).toBe("");
    if (worktree)
      expect(() => removeWorktree(fake.home, worktree)).toThrow(
        "modified or untracked",
      );
  } finally {
    rmSync(state, { recursive: true, force: true });
    fake.dispose();
  }
});
