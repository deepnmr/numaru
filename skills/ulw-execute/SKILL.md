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
- Evidence: first create a valid `.numaru/plans/<slug>.md` with frontmatter `title`, `status: draft`, ISO `created`, then `## Goal`, `## Steps` (numbered outcomes), `## Verification` (bullet criteria). Use that slug and its exact criterion number/text in `evidence {plan, criterion, kind: "command"|"file"|"note", command?, exitCode?, path?, text?}` records a report, it does NOT execute a check. Run the check first and record its real result. Keep command output/artifacts and unresolved failures.
- Durable state: use a task-specific `.numaru/ulw/<slug>/` directory in the project, containing brief.md, plan.md, progress.md and evidence references. Do not edit private engine ledgers. After compaction or restart read this state before resuming. Never reconstruct missing evidence from memory.
- Use read before edit, diagnostics on changed code, existing tests plus a real user-surface scenario. Never call tests alone end-to-end proof. Use available browser/computer-use skills when the actual surface requires them.
- upstream team_create, workflow DAG engine, Boulder continuation hooks, agentToolkit and an upstream DAG SDK environment variable are NOT installed. Use dependency-ordered task batches, explicit progress files, and numaru's bounded goal/todo continuation instead. A restart does not guarantee old worker resurrection or exactly-once orchestration. Do not promise unlimited or unattended execution.
- Respect existing dirty files and user permissions. No automatic commit, push, merge, purchase, or external delivery without the corresponding user authorization. Preserve higher-priority safety and tool rules.

# ULW execution

1. Select the explicitly provided plan; otherwise inspect project `.numaru/ulw/*/plan.md`, then legacy `.omo/plans/*.md` read-only. If selection is ambiguous, ask. Do not silently resume another session's active plan.
2. If no decision-complete plan exists, state the gap and draft one. An explicit request to execute a clear task authorizes implementation within that task, but not destructive/external operations. Ask when the objective or authorization is genuinely missing.
3. Register the goal and mirror all plan outcomes in todo before implementation. Record plan path, working directory, phase, dependencies and progress in the task directory; do not write fake Boulder state or invent a continuation hook.
4. Dispatch independent ready units together with disjoint write scopes; keep dependencies ordered. Have workers implement and capture test/QA evidence; assign a fresh reviewer to independently verify claims. Use supported task isolation/merge semantics or a task-owned worktree when appropriate; never merge unrelated dirty changes.
5. A reported worker success is a claim until checked. Run or independently inspect exact checks and real-surface evidence. On failure send concrete feedback, retain failed evidence and cap repeated identical attempts at two before surfacing the blocker. Do not mark blocked dependencies complete.
6. Update plan checkboxes/progress only after verification. Continue with ready independent outcomes; stop and report true blockers when none remain. No automatic PR/push/merge unless requested.
7. Run final acceptance checks, clean up task-owned resources and report completed/blocked outcomes, artifacts, and remaining gaps. Mark the goal complete only when all requested criteria pass.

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
