---
name: ultrawork
description: "Evidence-led end-to-end execution when the user explicitly asks for ultrawork or ULW; plan, delegate, verify and preserve resumable progress."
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

# Ultrawork

Open with `ULTRAWORK MODE ENABLED!` when executing this workflow.
1. Go through the whole list of skills, by the subject, the tools and the file types and not only by the words of the request. Open every one that could apply, and write into progress.md which ones you follow and why. Then read project instructions, relevant code/tests, and existing progress before changing anything. State the observable deliverable and scope.
2. Register the objective and 1-2 measurable criteria for a narrow known-pattern task, or 3+ for changes involving security, state, concurrency, new modules or integrations. Each criterion names its exact check and pass observable. Record the stop condition.
3. Write the ordered plan and decisions in the task directory, then mirror outcomes in todo. Plan directly for known procedures; use a planning helper only for genuinely unresolved design choices. Ask only for blocking owner decisions.
4. Delegate independent scopes in one batch; keep coupled edits together. Use quick for mechanical units, deep for cohesive hard decisions, review for independent checking. Do not invent tools or spawn successful-looking no-op teams.
5. For each outcome: read, change minimally, run targeted tests/diagnostics and the real scenario, clean up owned resources, record evidence, then mark done. Record blockers honestly; never skip a failed test to turn the run green.
6. Re-read the diff and acceptance criteria; request an independent review when the user asks or the written plan requires one. Verify concerns before fixing them. Stop repeating an identical failed approach after two attempts and report the blocking fact.
7. Results the user asked for (files, data, reports) lie in a lasting place, never in a temporary folder or a worktree that is cleaned up; move them out first. Complete the goal only with actual evidence. Report results, remaining risks, the final paths of what was made, and any unverified surface. Stop when the requested observable result is achieved.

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
