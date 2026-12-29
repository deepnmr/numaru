---
name: ulw-plan
description: "Explore-first, decision-complete planning without product edits; activate only when the user requests ulw-plan or explicitly selects this planning workflow."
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

# ULW planning

Open with `ULW-PLAN MODE ENABLED!`. Planning is not implementation.
1. Explore the actual repository with read-only tools and, when useful, independent explore helpers. Identify affected users, desired behavior, current gaps, dependencies, test strategy and risks.
2. Record a draft under the task directory. Resolve discoverable facts yourself. Ask only genuine owner choices that block a decision-complete plan; state safe reversible assumptions.
3. Present the approach and request explicit approval using ask, with the header `Approval`. A missing/dismissed answer is not approval. Until approval write draft artifacts only; no product edits or implementing children. Approval authorizes the final plan, not implementation.
4. Write one final plan with scope/exclusions, exact paths, dependency waves, atomic `- [ ] N. ...` outcomes, acceptance checks, concrete QA commands, cleanup and rollback. Preserve the source of each significant assumption.
5. Run an independent read-only review using the available review agent, by default unless the user declines. Resolve criterion-linked blockers; cap revision loops at five and report unresolved blockers rather than claiming approval.
6. Hand off the plan path and review verdict. Execution requires a separate explicit ulw-execute request. Do not automatically execute after planning approval.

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
