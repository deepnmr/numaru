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
- Evidence: first create a valid `.numaru/plans/<slug>.md` with frontmatter `title`, `status: draft`, ISO `created`, then `## Goal`, `## Steps` (numbered outcomes), `## Verification` (bullet criteria). Use that slug and its exact criterion number/text in `evidence {plan, criterion, kind: "command"|"file"|"note", command?, exitCode?, path?, text?}`. That tool records a report, it does NOT execute a check. Run the check first and record its real result. Keep command output/artifacts and unresolved failures.
- Durable state: use a task-specific `.numaru/ulw/<slug>/` directory in the project, containing brief.md, plan.md, progress.md and evidence references. Do not edit private engine ledgers. After compaction or restart read this state before resuming. Never reconstruct missing evidence from memory.
- Use read before edit, diagnostics on changed code, existing tests plus a real user-surface scenario. Never call tests alone end-to-end proof. Use available browser/computer-use skills when the actual surface requires them.
- Runs and plans go on by themselves: `ulw_loop` holds the goals of a ulw-loop run, `ulw_work` the plan of a ulw-execute run. After a finished turn numaru starts the next one, at most eight times in a row and only when their state changed. Work with an order runs as a graph with `workflow` (read the mass-ulw skill first); helpers that must talk to each other form a team with `team_create`. Both go on after a restart; `task` helpers do not.
- Respect existing dirty files and user permissions. No automatic commit, push, merge, purchase, or external delivery without the corresponding user authorization. Preserve higher-priority safety and tool rules.

# ULW loop

The run lives in the `ulw_loop` tool. Its files are below `.numaru/ulw-loop/<session>/`; never edit them by hand. Every answer names nextActions: read them before you decide.
1. `{op:"create", brief, goals:[{title, objective, successCriteria:[{scenario, expectedEvidence, userModel, essential}]}]}`. Write criteria before any work: the literal command, request or page action, and the one observation that decides pass or fail. Narrow work needs 1-2 criteria; new modules, security, data changes, concurrency or outside integrations need 3 or more, covering the main case, an edge, a neighbour that must keep working and the likely attack. Say in each objective when to stop. Without goals the list items of the brief become goals with placeholders you must replace.
2. Register the returned objective with goal_set, word for word, and mirror the steps in todo. When an answer warns that the registered goal differs, and that goal is other work, stop: checkpoint blocked and ask the user which one counts. Never replace it yourself.
3. `{op:"next"}` starts a goal and names its attemptDir. Put every artifact of the goal there.
4. For each criterion: do the work, run its scenario on the real surface yourself, stop what you started, then `{op:"evidence", goalId, criterionId, status, evidence, artifacts}`. Proof belongs to the files it was taken from: numaru notes their state with every pass, and after a change you run the scenario again instead of repeating the old result. Three failures of one criterion, or five rounds on one goal, end it: checkpoint failed with the diagnosis.
5. `{op:"checkpoint", goalId, status:"complete", evidence}` when the essential criteria pass; `blocked` or `failed` otherwise. Then `next`.
6. Discoveries change the plan through `{op:"steer", kind, evidence, rationale, ...}`: add_subgoal, split_subgoal (children), reorder_pending (order), revise_pending_wording, revise_criterion, annotate_ledger, mark_blocked_superseded. A change that makes completion easier to claim is refused.
7. The last goal needs every criterion of the plan and a gate: `{op:"gate_template"}`, which also names proof that is older than the last change (run that again first, then change nothing more), then test by hand, have one `review` helper judge brief, diff and proof and write its report, fill the form and checkpoint with `gate` (object or path). Findings of the review go in with `{op:"review_blockers"}`; review the fixes at most twice, then ask the user.
8. After a restart or compaction start with `{op:"status"}`. A finished run is not reused: unrelated work belongs in a new session.
9. When the last checkpoint is accepted, close todo, call goal_update complete, report and stop.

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
