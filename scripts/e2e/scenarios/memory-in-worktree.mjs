// A helper in a worktree of its own reads the memory of the session's checkout, and a worktree that had a memory of
// its own keeps it: its notes come over and the person is told.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function (world) {
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git(world.work, "init", "-q");
  writeFileSync(join(world.work, "file.txt"), "base\n");
  git(world.work, "add", ".");
  git(world.work, "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-qm", "initial");
  world.settings({ memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } }, kibitzer: { enabled: false } });
  world.script([
    { match: "^remember$", toolCalls: [{ name: "memory", arguments: { op: "save", name: "orbit-rule", description: "Orbit rule", body: "Deploys wait for the ORBIT-WINDOW." } }] },
    { onTool: "^memory$", match: "^remember$", text: "saved" },
    { match: "^isolated child$", text: "done" },
    { match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "isolated child", isolated: true }] } }] },
    { onTool: "^task$", text: "$RESULT" },
    { match: "^recall$", toolCalls: [{ name: "memory", arguments: { op: "search", query: "orbit" } }] },
    { onTool: "^memory$", match: "^recall$", text: "$RESULT" },
  ]);
  check((await world.ask("remember")).code === 0, "saved in the checkout");
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const [outcome] = JSON.parse(run.answer);
  check(outcome.state === "completed" && outcome.worktree?.path, run.answer.slice(0, 800));
  // What a helper process with the memory runs in: the worktree of an isolated task.
  const recalled = await world.ask("recall", { cwd: outcome.worktree.path });
  check(recalled.answer.includes("ORBIT-WINDOW"), `the worktree of the helper has the memory of the checkout: ${recalled.answer.slice(0, 500)}`);

  // A worktree made by hand that kept a memory of its own under the folder rule of before.
  const linked = join(world.home, "linked");
  git(world.work, "worktree", "add", "-q", linked);
  world.settings({ memory: { autoIdentity: "path", facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } }, kibitzer: { enabled: false } });
  world.script([
    { match: "^keep$", toolCalls: [{ name: "memory", arguments: { op: "save", name: "worktree-rule", description: "Worktree rule", body: "Only the WORKTREE-WORD." } }] },
    { onTool: "^memory$", match: "^keep$", text: "kept" },
    { match: "^look$", toolCalls: [{ name: "memory", arguments: { op: "read", name: "worktree-rule" } }] },
    { onTool: "^memory$", text: "$RESULT" },
  ]);
  check((await world.ask("keep", { cwd: linked })).code === 0, "saved in the worktree");
  world.settings({ memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } }, kibitzer: { enabled: false } });
  const looked = await world.ask("look", { cwd: world.work });
  check(looked.answer.includes("WORKTREE-WORD") === false, `not shared before it is taken over: ${looked.answer.slice(0, 300)}`);
  const moved = await world.ask("look", { cwd: linked });
  check(moved.answer.includes("WORKTREE-WORD"), `the worktree still has its note: ${moved.answer.slice(0, 300)}`);
  check(`${moved.stdout}${moved.stderr}`.includes("now shares the memory of its main checkout"), `the person is told: ${moved.stderr.slice(-800)}`);
  const shared = await world.ask("look", { cwd: world.work });
  check(shared.answer.includes("WORKTREE-WORD"), `the main checkout has it now: ${shared.answer.slice(0, 300)}`);
}
