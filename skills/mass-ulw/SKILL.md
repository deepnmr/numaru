---
name: mass-ulw
description: "Dependency-ordered ULW fan-out using numaru task waves; use for explicit mass-ulw or a DAG-shaped multi-agent assignment."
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

# Mass ULW

This is a task-wave adaptation, NOT the upstream native workflow DAG runtime. No workflow tool, SDK, exactly-once node replay or /dag UI is installed.
1. Write a phase graph in plan.md: stable node IDs, dependency IDs, disjoint file scopes, input/output artifacts, category, exact verification and stop conditions. Reject missing dependencies/cycles before dispatch.
2. Register the phase objective (reuse an active ulw-loop/execute goal) and mirror each node outcome in todo. Decide ownership of shared contracts before workers start.
3. Dispatch all dependency-ready nodes in a single task batch, bounded by configured concurrency. Every child receives a self-contained assignment and explicit handoff paths; downstream nodes read verified upstream results, not guessed outputs.
4. Record task IDs and outcomes in progress.md. A completion notification alone is not proof: verify its deliverable before releasing dependencies. Keep coupled edits together and never allow concurrent workers to overwrite the same file.
5. For a failed node, preserve evidence, block its dependents, and rerun only that unit after a concrete correction; do not claim transactional retry/amend semantics. Cancel obsolete workers and verify they ended before replacement writes.
6. At each completed wave update artifacts/checkpoints and dispatch the next ready wave. On restart reconcile actual task state before any replay; seek confirmation before repeating an external effect.
7. Run an independent final verification node, clean up resources, and report per-node outcomes and the requested observable result. Finish only when the phase criteria hold; create a separate graph for a new phase.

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
