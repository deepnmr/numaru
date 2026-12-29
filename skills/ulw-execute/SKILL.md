---
name: ulw-execute
description: "Execute an explicitly selected written ULW plan in dependency-ordered batches with real evidence and resumable progress."
---

## Numaru runtime contract

This is a numaru-native adaptation of the user's local upstream ULW workflows, not an installation of the upstream runtime. Follow the actual tool schemas. Never call a missing tool, assume an upstream SDK environment variable, or claim full upstream runtime parity.

- Goal: `goal_set {objective}`, `goal_status {}`, `goal_update {state: "complete"|"blocked", reason?}`. One active objective; do not overwrite unrelated active work.
- Checklist: `todo` with init/start/done/append/view. Each item names one verifiable outcome.
- Delegation: `task {tasks: [{agent?, category?, prompt, ...}], background: true}`; use actual configured categories (default, quick, deep, plan, review, explore). Give each child TASK, DELIVERABLE, SCOPE, VERIFY, STOP WHEN and all needed context. Use task_output/task_send/task_cancel with id or name. Never use upstream task_id/run_in_background/subagent_type fields. At a home/root cwd, child delegation may be refused: use a project-scoped session rather than pretending a spawn succeeded.
- Read-only helpers run together; parent writes/edits/bash are blocked until helpers finish or are cancelled. Do not schedule parent mutation work concurrently with those helpers.
- Evidence: first create a valid `.numaru/plans/<slug>.md` with frontmatter `title`, `status: draft`, ISO `created`, then `## Goal`, `## Steps` (numbered outcomes), `## Verification` (bullet criteria). Use that slug and its exact criterion number/text in `evidence {plan, criterion, kind: "command"|"file"|"note", command?, exitCode?, path?, text?}`. That tool records a report, it does NOT execute a check. Run the check first and record its real result. Keep command output/artifacts and unresolved failures.
- Durable state: use a task-specific `.numaru/ulw/<slug>/` directory in the project, containing brief.md, plan.md, progress.md and evidence references. Do not edit private engine ledgers. After compaction or restart read this state before resuming. Never reconstruct missing evidence from memory.
- Use read before edit, diagnostics on changed code, existing tests plus a real user-surface scenario. Never call tests alone end-to-end proof. Use available browser/computer-use skills when the actual surface requires them.
- Runs and plans go on by themselves: `ulw_loop` holds the goals of a ulw-loop run, `ulw_work` the plan of a ulw-execute run. After a finished turn numaru starts the next one, at most eight times in a row and only when their state changed. Work with an order runs as a graph with `workflow` (read the mass-ulw skill first); helpers that must talk to each other form a team with `team_create`. Both go on after a restart; `task` helpers do not.
- Respect existing dirty files and user permissions. No automatic commit, push, merge, purchase, or external delivery without the corresponding user authorization. Preserve higher-priority safety and tool rules.

# ULW execution

1. Find the plan with `ulw_work {op:"plans"}`. Several candidates: ask. None that is complete enough: say what is missing and write one first, with top-level boxes `- [ ] 1. ...` below `## TODOs` and `- [ ] F1. ...` below `## Final Verification Wave`. An explicit request to execute allows the work of the plan, not destructive or outside actions.
2. `ulw_work {op:"start", plan, worktree?}` ties the plan to this session. With `--light` in the request add `light: true` (see below). From then on numaru carries it on until no box is open. Register the goal with goal_set and mirror every box in todo.
3. You lead; helpers implement. Take the first open box and every other box whose dependencies are done, cut them so that no two helpers write the same file, and send them out in one batch. Each helper gets the goal, exact files, existing tests to read first, limits, the commands to run and the one real scenario that proves it.
4. A helper saying done is a claim. Read the diff, run the checks and the scenario, and let a fresh `review` helper try to break anything risky.
5. Only then turn `[ ]` into `[x]` and record commands, artifacts and cleanup with `ulw_work {op:"note", text}`.
6. The same failure twice in a row, three failed attempts, or 4 hours since its first helper started end a box: mark it `[~]` with one line that says what is missing, mark every box that depends on it `[~]` too (`blocked by <number>`), drop their todo items, note it, and go on with the rest. The `F` boxes never depend on a blocked box: they check what was built and name the gap. A blocked box is closed, not met, and is not opened again as a new box in this run.
7. A defect inside the reach of your change becomes a new box. One outside it is reported, not fixed.
8. When no box is open run the final checks of the plan, clean up and `ulw_work {op:"complete"}`. Every box `[x]`: goal_update complete, and report results and artifacts. Any box `[~]`: this is a delivery in part, never a success. Its answer says `partial` and lists the boxes under `unmet`; call goal_update blocked with them as the reason, and begin the report with what is missing and why. `pause` when only the user can go on, `abandon` when the plan is given up. No commit, push or merge unless the user asked.

## `--light`

For a plan of plain work, when the user writes `--light` or asks for one check at the end. Never choose it yourself; without it every rule above holds. It is kept with the plan, so a resumed session goes on the same way; `light: false` at `start` ends it. Plan, goal, todo, helpers and side-by-side work stay. Only this changes:

- At most one worktree for the whole plan.
- A box becomes `[x]` when its helper reports it done and the tests of that helper pass. No review of single boxes and no note for each of them (instead of steps 4 and 5).
- When no numbered box is open, check once: all commands of the plan and one scenario on the real surface against its acceptance checks, kept as one artifact. The `F` boxes are part of this pass. Record its result with `ulw_work {op:"note", text}`, also when it fails.
- A failed pass goes back to the helpers, then the whole pass runs again. The same failure twice in a row or three failed passes end it: mark what is not met `[~]` and report a delivery in part, as in step 8.

## Evidence and recovery checklist

Before changing code, identify the existing tests for that behavior.
A command recorded in a journal is not proof that it ran.
Capture the command exit status and the artifact it actually produced.
Distinguish a failed criterion from a tool or environment failure.
Never mark an untested surface as passing.
On interruption preserve the last verified outcome and next action.
Reconcile running children before repeating their work.
Keep failures and uncertainties visible in the final handoff.
Remove only task-owned temporary resources after their processes stop.
Do not remove artifacts the user needs to inspect the result.
