---
name: ulw-loop
description: "Durable, evidence-bound goal execution with checkpointed phases; use when the user explicitly asks for ulw-loop or resumable ULW work."
---

## Numaru runtime contract

This is a numaru-native adaptation of the user's local upstream ULW workflows, not an installation of the upstream runtime. Follow the actual tool schemas. Never call a missing tool, assume an upstream SDK environment variable, or claim full upstream runtime parity.

- Goal: `goal_set {objective}`, `goal_status {}`, `goal_update {state: "complete"|"blocked", reason?}`. One active objective; do not overwrite unrelated active work.
- Checklist: `todo` with init/start/done/append/view. Each item names one verifiable outcome.
- Delegation: `task {tasks: [{agent?, category?, prompt, ...}], background: true}`; use actual configured categories (default, quick, deep, plan, review, explore). Give each child TASK, DELIVERABLE, SCOPE, VERIFY, STOP WHEN and all needed context. Use task_output/task_send/task_cancel with id or name. Never use upstream task_id/run_in_background/subagent_type fields. At a home/root cwd, child delegation may be refused: use a project-scoped session rather than pretending a spawn succeeded.
- Read-only helpers run together; parent writes/edits/bash are blocked until helpers finish or are cancelled. Do not schedule parent mutation work concurrently with those helpers.
- Evidence: first create a valid `.numaru/plans/<slug>.md` with frontmatter `title`, `status: draft`, ISO `created`, then `## Goal`, `## Steps` (numbered outcomes), `## Verification` (bullet criteria). Use that slug and its exact criterion number/text in `evidence {plan, criterion, kind: "command"|"file"|"note", command?, exitCode?, path?, text?}` records a report, it does NOT execute a check. Run the check first and record its real result. Keep command output/artifacts and unresolved failures.
- Durable state: use a task-specific `.numaru/ulw/<slug>/` directory in the project, containing brief.md, plan.md, progress.md and evidence references. Do not edit private engine ledgers. After compaction or restart read this state before resuming. Never reconstruct missing evidence from memory.
- Use read before edit, diagnostics on changed code, existing tests plus a real user-surface scenario. Never call tests alone end-to-end proof. Use available browser/computer-use skills when the actual surface requires them.
- upstream team_create, workflow DAG engine, Boulder continuation hooks, agentToolkit and an upstream DAG SDK environment variable are NOT installed. Use dependency-ordered task batches, explicit progress files, and numaru's bounded goal/todo continuation instead. A restart does not guarantee old worker resurrection or exactly-once orchestration. Do not promise unlimited or unattended execution.
- Respect existing dirty files and user permissions. No automatic commit, push, merge, purchase, or external delivery without the corresponding user authorization. Preserve higher-priority safety and tool rules.

# ULW loop

This adaptation uses numaru goal/todo continuation and progress files; it does not install the upstream loop SDK or its transactional criterion store.
1. Read existing task state first. Create brief.md and plan.md with aggregate objective, phase IDs, dependencies, per-phase success criteria, exact evidence scenarios and WHEN TO STOP. Register the aggregate using goal_set and initialize todo.
2. Acquire the next dependency-ready phase by recording its ID and in-progress status in progress.md. One lead owns this file; workers report evidence, they do not concurrently rewrite checkpoint state.
3. Execute the phase with ultrawork discipline. Use task batches for independent lanes and wait for their terminal results before dependent work.
4. Check every criterion against observed evidence; record pass/fail/blocked, artifact paths, exact commands and the code revision tested. Evidence becomes stale when relevant inputs change; rerun rather than relabel it.
5. Checkpoint phase completion in progress.md only after its gates pass. Record discoveries, cleanup, next phase and altered dependencies immediately. Do not require or perform a git merge just to create a checkpoint.
6. After a restart/compaction read brief, plan and progress, inspect goal_status and todo, and verify any former workers' status before resuming. Never replay external effects merely because a delivery repeats.
7. Bound execution by numaru's configured continuation limits. When exhausted or truly blocked, preserve the next action and explain the limitation rather than promising an infinite loop. Complete the aggregate only when the stop condition is observed.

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
