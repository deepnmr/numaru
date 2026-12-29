import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function (world) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: world.work, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  writeFileSync(join(world.work, "file.txt"), "base\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  world.script([
    {
      match: "^isolated child$",
      toolCalls: [
        { name: "write", arguments: { path: "child.txt", content: "child\n" } },
      ],
    },
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: { tasks: [{ prompt: "isolated child", isolated: true }] },
        },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const outcome = JSON.parse(run.answer)[0];
  check(outcome.state === "completed", run.answer);
  check(
    outcome.worktree.path !== world.work &&
      outcome.worktree.branch === `numaru/task-${outcome.id}`,
    run.answer,
  );
  equal(git("status", "--porcelain"), "", "parent remains clean");
  check(
    realpathSync(outcome.worktree.path).startsWith(
      join(realpathSync(world.home), ".numaru", "worktrees") + "/",
    ),
    outcome.worktree.path,
  );
  check(
    (statSync(outcome.worktree.path).mode & 0o777) === 0o700,
    "private worktree folder",
  );
  world.script([
    {
      match: "^merge$",
      toolCalls: [
        { name: "task_merge", arguments: { id: outcome.id, mode: "patch" } },
      ],
    },
    { onTool: "^task_merge$", text: "$RESULT" },
  ]);
  const merged = await world.ask("merge", {
    args: ["--session", world.sessionFiles()[0], "--approve-task-merge=true"],
  });
  check(
    merged.code === 0 && merged.answer.includes("Merged task by patch") && merged.answer.includes(`The task folder stays at ${outcome.worktree.path}`),
    `${merged.code}: ${merged.stderr}; ${merged.stdout.slice(-1000)}`,
  );
  equal(
    readFileSync(join(world.work, "child.txt"), "utf8"),
    "child\n",
    "merged child change",
  );
  check(
    existsSync(outcome.worktree.path),
    "merged worktree retained for user review",
  );
}
