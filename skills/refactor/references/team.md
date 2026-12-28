# Refactoring with several helpers

Worth it when at least three steps touch different files and need nothing from each other. Otherwise go through the steps yourself.

## What the plan must say

Ask the planner for this in addition, and send the plan back when something is missing:

- number of steps, how many are independent, how many wait for others
- for each step: files and places, what it waits for, kind, and why
- kind `mechanical`: rename, move, inline, extract a variable, change a signature without new logic at the callers
- kind `reasoned`: extract a function, rebuild a condition, change a pattern, change an interface across files

## Which tool

- Steps with an order and no need to talk: one graph with `workflow` (read the mass-ulw skill). One node per step, category `quick` for `mechanical`, `deep` for `reasoned`; `dependsOn` follows the plan; one node with category `review` after each group and one at the end.
- Steps where helpers will have questions: a team with `team_create`, two members with `quick` and two with `deep`. More do not make it faster; at most five helpers work on one model at a time. Put the steps on the shared list with `task_create`, with `blocked_by` from the plan.

## Every helper is told

```text
You carry out single steps of a refactoring. The behaviour of the program stays the same.
Goal and limits: <two or three sentences, patterns to follow, what must not break>
For a step: read the files, make exactly the change that is described, run code_diagnostics on them. Touch no other file.
If a step is unclear or would need more than it says, stop and report UNCLEAR with the reason. Do not guess.
Do not run the whole test suite, do not commit, do not take back the work of others.
Report the files, the result of the diagnostics, and one sentence on what changed.
```

## Checking

Who makes a change does not approve it. After each finished step or group, somebody else runs the checks: in a graph the `review` node, beside a team a `task` with the category `review`. It gets the changed files, the exact commands and the numbers from before, and answers `PASS`, or `FAIL` with the test, the error and the place that causes it.

Tests that run while another helper writes say nothing. Let the checker begin when no step is at work on files that its tests read.

- `PASS`: tick off the step.
- `FAIL`: give the error to the one who made the change. After three times, stop this step and ask the user, with what was tried.
- `UNCLEAR`: find the answer yourself, tell everybody whom it concerns, and hand the step out again.

You keep the overview and change no files while helpers are at work.

## At the end

`team_delete` in every case, also after stopping. Then step 6 of the skill, done by you: the helpers have each seen only a part.
