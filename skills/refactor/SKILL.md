---
name: refactor
description: "Restructures code without changing what it does: map, tests, plan, small checked steps. Use to refactor, extract, rename across files, simplify a structure or move away from an old API."
---

# Refactor

The program does the same afterwards, and you can prove it. Understand first, then change in steps that are each checked and can each be taken back.

The request names a target (file, name, pattern or description) and may add:

- `--scope=file|module|project`: how far you may go; `module` when left out.
- `--strategy=safe|aggressive`: `safe` when left out. `aggressive` permits larger steps, and only where tests cover the code.

Track the six steps with `todo`.

## 1. Is it clear?

| Request | Do |
|---|---|
| a certain file or name, or "turn X into Y" | go on |
| "improve", "clean up" without a direction | ask which improvement is meant |
| the extent or the result is open | ask, with your recommendation |

Ask once with `ask`: what you understood, what is open, two or three ways with their consequences, and the one you would take. Without an answer take the smallest reading that fits the words, and say so. If the user wants different behaviour, that is no refactoring: separate the two and do one after the other.

Look at `git status`. Changes that were there before stay apart from yours.

## 2. Map

Send `explore` helpers side by side, each with the target and one question: where it is defined and used; what depends on it and on what it depends; where the project solves similar things and how; which tests touch it; which layers and borders surround it.

Look yourself meanwhile: `code_definition`, `code_references`, `code_symbols`, `code_search` for shapes, `code_diagnostics` for the state before. Text search finds what these miss: names in strings, configuration, templates, documentation, generated code.

Write down: the files at the centre, the callers, the outer edge, each with its risk and its tests; the patterns to follow; what must not break (public interfaces, stored data, messages to other programs).

## 3. Tests

Find the commands for tests, types, lint and build, and run them **now**. What fails already is written down; it is not your fault, but it must not hide yours.

| Tests that cover the target | Then |
|---|---|
| most of it (over 80%) | run them after each step |
| about half (50 to 80%) | first add tests for what you will touch |
| little (under 50%) | stop: propose to write tests first |
| none | no `aggressive`; tests first, or the user decides to go on without |

Measure the coverage where the project can; otherwise estimate from the tests and call it an estimate. For little or none, ask: tests first (recommended), go on with checks by hand, or leave it. New tests describe what the code does today, faults included, and you have seen each of them fail once: `<programming>/scripts/mutation-proof.mjs` breaks a place, runs the tests and puts it back (`<programming>` is the folder of that skill, beside the folder of this file). If a cancel, a retry, a time limit or a second call can come between two steps of the target, tests are not the whole proof: model the present behaviour first and keep that model green after every step (`<programming>/references/tla.md`), and one of the tests brings the real code into the order the model checks. A fault you find is reported, not repaired in passing.

## 4. Plan

For more than three files or steps give the map, the state of the tests and the limits to `task` with the agent `plan`. Ask for steps that are each complete, checkable and reversible, in the order of their dependencies, with files and places, the check, and the way back. Also ask which steps touch different files and could run side by side.

Read the plan against the map: every caller is dealt with, nothing is broken in between, every step has its check. Put the steps into `todo`. Show the plan to the user when a public interface changes or more files are touched than they will expect.

## 5. Carry it out

One step at a time:

1. Read the file as it is now.
2. Change it with the narrowest tool: `code_rename` for names and `code_rewrite` for shapes. Both only show what would change; look at every place and then make the change with `edit`. Use `edit` directly for the rest.
3. `code_diagnostics` on the changed files: nothing new. Then the tests that belong to the step, then the types.
4. Good: the step is done. Not good: stop, take back this step alone, find the cause, and only then try again. Never build on a failing step.

**With helpers.** When three or more steps touch different files, they can run side by side. `references/team.md` in the folder of this file says how the work is divided and who checks it.

**Commits.** After each group that belongs together, if the user wants commits or the project works that way; then follow the git skill. Otherwise leave the changes uncommitted and name the groups in the report.

## 6. Check the whole

All tests, types, lint and build, compared with step 3. Look through `git diff` once from top to bottom: no foreign change, no left-over of the old structure, no comment that describes the change instead of the code. Search for the old names once more. Then try the program the way its user does.

Report: what is different and why it is better, files, the state of each check before and after, what you did not touch, faults you found. "No change in behaviour" may be said only for what a test or a try has shown.

## Stop and ask

- nothing covers the target and the user has not decided
- a public interface or stored data would change
- three failures in a row at the same step
- the work grows beyond `--scope`

## Never

- make a test weaker or delete it so that it passes
- silence the type checker (`as any`, `@ts-ignore`, `# type: ignore`)
- change behaviour, dependencies and structure in one step
- raise a library to a new version because an old call is in the way. Look up the recommended replacement in its documentation; a new version is a request of its own
