---
name: mass-ulw
description: "Runs work as a dependency graph of helpers with the workflow tool: ordered stages, repair of single nodes, resume after a restart. Use for mass-ulw, a DAG of tasks or staged fan-out."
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

# Mass ULW

Use a graph when the order is the point: C needs what A and B leave behind. Independent pieces are simpler with one `task` batch. Helpers that must talk to each other on the way are a team (`team_create`).

**Read `references/planning.md` in the folder of this file, all of it, before you write a graph.** It says how to cut the work, which category a node gets, what a node prompt must hold, and what to do when nodes fail.

## As large as the request

The request decides how many nodes there are, and few is the normal case. Look around yourself first: list the files, read the change, count the items. Nodes come from what is there, not from a pattern. An ordinary request gets a handful of nodes, and you check the result yourself. More nodes, and nodes that only check, are for a user who wants everything covered ("all of them", "thoroughly", an audit, research on a large scale) or for work that a finished run has brought to light.

## One run, one phase

A run covers one phase: the unit your loop closes with proof (a success criterion, a plan wave). Put every stage of that phase that you can already write into one graph before the start, tied together with `dependsOn`. A new phase gets a new run with a new key. When a stage can only be written after you have read a result, let the run settle and `amend` it.

Under `ulw-loop` or `ulw-execute` those own the goal, the criteria and the checkpoints; this skill owns only the runs. Otherwise a job that takes several runs gets one goal with `goal_set` first, unless one is active, and its check is part of the objective. A single run needs none. Either way the work is done when its check passes, not when the last node says so.

Decisions that only the user can take (scope, cost, anything that cannot be undone) are asked with `ask` before the run starts. No answer is no permission. Committing, pushing, buying and writing to people need the user's word, inside a node as well.

## Start

```json
{"action": "start", "definition": {
  "key": "docs-refresh-1", "name": "Docs refresh",
  "nodes": [
    {"id": "audit", "category": "quick", "prompt": "TASK: ... DELIVERABLE: .numaru/ulw/docs/audit.md ... STOP WHEN: ..."},
    {"id": "rewrite", "category": "default", "dependsOn": ["audit"], "prompt": "TASK: Read .numaru/ulw/docs/audit.md. If it is missing, report FAIL. ..."}
  ]}}
```

- `start` returns at once with a `run_id`. Keep it. The session is woken when the run has ended, never for a single node. Do something else, or end your turn. Do not ask for a snapshot again and again.
- `dependsOn` is an order and nothing else. Data travels through files: the first prompt names the path it writes, the next prompt names the same path to read.
- A node starts when its own dependencies are completed, not when a whole wave is.
- Same key and same graph: you get the run that exists. Same key and another graph: `definition_conflict`.
- An answer to `start` may carry advice. It never holds the run up. Act on it only when it names a real gap: a graph whose result you check yourself needs no node for that.
- `load_skills` puts skill texts before the prompt. They are fixed at the start.

## Look

- `snapshot` shows every node, results up to 2000 characters, and the file with the whole text. `/dag` shows the user the same run wave by wave.
- `wait` returns at once while the run is at work. `detach: false` blocks; use it only when there is nothing else to do.
- A node marked QUIET may be in one long command. Silence is not failure.

## Repair, do not start over

| Situation | Action |
|---|---|
| Nodes failed or were cancelled | `retry` with the run_id. Completed nodes keep their results; what was skipped behind a failed node comes back too. |
| One prompt was wrong | `retry` with `node_id` and `prompt`. |
| A node at work drifts | `send` with `node_id` and the exact limit it crossed. |
| A node ended but its work is incomplete | `send` while the run is at work or has failed: it goes on with everything it knows. If it cannot be reached, `retry`. In a failed run, `retry` and `amend` wait until such a node has ended; `cancel` stops only that node. |
| A run is completed and a result is not good enough | `amend` with a corrected prompt for that node. |
| The graph itself was wrong | `amend` with the whole corrected definition. Only changed and new nodes run, and what depends on them. |
| The goal was dropped | `cancel` with a reason. Never out of impatience. |

`retry` and `amend` need a run that has settled; before that the answer is `run_still_active`. A completed node is not retried, it is amended.

## Stop, guide, resume

This is the one place for holding a run and going on with it. Stop a run when the user asks for it, or when its course must change before more work is done: a wrong premise found by one node, a limit the user has just set.

1. **Stop.** `{"action": "stop", "run_id": ...}`. Only a run at work can be stopped. Its helpers end and keep what they did; nothing starts until you resume. A run stopped this way stays stopped when the session is opened again or taken over by a fork.
2. **Guide, while it is stopped.** `guide` with `message` adds words for the whole run, or for one node with `node_id`. The answer names a `guide_id`: `guide` with that id and a new `message` changes it, with `remove: true` takes it back. Guidance is a draft until resume. `cancel` with `node_id` drops one node; `retry` only stages nodes, they run at resume. `cancel` without `node_id` ends the whole run, and `amend` goes on at once with the new graph: use it only when guidance cannot say it.
3. **Resume.** `{"action": "resume", "run_id": ...}`. Nodes go on where they were. A node at work receives the guidance as a message; a node that starts later finds it at the end of its prompt. Sent guidance can no longer change (`guidance_frozen`): give new guidance at the next stop.

`guide` and `resume` answer `run_not_user_paused` for a run that is at work, ended, or paused only because its session ended. A node at work in a run that was not stopped is steered with `send`, not with guidance.

## After a restart

Runs are written down step by step. When the session ends, unfinished runs pause; when it is opened again they go on by themselves, completed nodes are kept, and a node that was cut off continues its own conversation. A run the user stopped is the exception: it waits for `resume`. An outside effect of a node that was cut off may have happened already: check before you let it happen again.

## The end of a run

A completed node is a claim. For each node take its prompt, open what it owed, run the check it names, and look for work nobody asked for. Have it corrected (the table above says how) until your own check passes. When one command decides, run it yourself. Then record the proof where the goal wants it (`ulw_loop`, `ulw_work` or `evidence`), and tell the user what was not reached.

A graph that will be needed again is kept in a file and started by its name: read the dag-library skill first.
