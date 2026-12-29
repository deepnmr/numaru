---
name: remove-ai-slops
description: "Takes the ballast of generated code out of recent changes, with tests that hold the behaviour. Use to deslop, tidy a branch, prune tests, or remove needless comments, guards, layers, dead code."
---

# Remove slop

Generated code often says too much: comments that repeat the line, checks for what cannot happen, layers for one caller. You take that out of a limited set of files. What the code does stays the same, and tests show it **before** the first line goes.

When in doubt, leave it. A piece too many is a flaw; a missing check is a fault.

Track the steps with `todo`.

## 1. Files

Files named in the request, otherwise what this branch changed:

`git diff --name-only --diff-filter=d $(git merge-base <main branch> HEAD)` and the new files from `git status --short`.

Leave out generated, foreign and binary files and lock files. Tell the user the list. Nothing outside it is changed; what you notice elsewhere goes into the report.

## 2. Hold the behaviour

For each file: what can others see of it (exported functions, commands, answers, messages), and does a test fail when that changes?

- Where nothing does, write the narrowest test for today's behaviour first. Test results, not the way to them, and never against a value that the tested code itself delivers.
- Before you remove a check at a border (input of users, answers of other systems, files, network), there must be a test with bad input that would fail without the check. No such test, no removal.
- Texts such as prompts, skills and documents have no such behaviour. Do not test their wording; test only values a program reads out of them.

Run the tests before you change anything.

- A test that fails already is a fault you found, not a reason to stop. Write it down with its message (the list "red before"), use it as proof for nothing, and neither repair nor delete it in this pass. What only a red test would hold counts as not held: write a test of your own for it, or leave that code alone.
- All others must pass now and after each step.
- If the tests cannot be run at all, stop and say so: without a firm ground nothing is removed.

If tests are among the files, or you wrote some, let the `programming` skill look at them. `<programming>` is its folder, beside the folder of this file:

`node <programming>/scripts/check-test-junk.mjs <test files>`

What it finds is a candidate for kind 9, no verdict. A test of your own that it names is written anew.

## 3. Should it exist at all?

Ask this for each new unit before you look at single lines, and take the first answer that fits:

1. **Nobody needs it.** Delete it.
2. **The project already has it.** Call that.
3. **The language, the platform or an installed library has it.** Use that.
4. **It is needed.** Then make it smaller, by `references/kinds.md` in the folder of this file.

One function replaced by a call that exists is worth more than fifty removed comments. If the change repairs a fault, look at all callers: one repair at the common place is better than a guard at each of them.

Write a short plan: for each file what goes, in which order, and the risk. A shortcut that you leave on purpose is marked in the code with `debt:`, its limit, and what must happen for it to be replaced; it is also named in the report.

## 4. Remove

Read `references/kinds.md`. It lists ten kinds, each with what must stay. Work from harmless to risky: comments, dead code, needless checks, duplicates, tangled code, needless layers and wrong borders, waste of time and memory, tests that need a better assertion, files that are too large. Tests that shall go wait for step 5.

- Up to three files: do it yourself.
- More: hand out one file per helper with `task`, category `deep`, `skills: ["remove-ai-slops"]`, at most five at once and the next five when these are done. Helpers run at the same time only if their files do not depend on each other. Each prompt needs: the file; the absolute path of `kinds.md`; that behaviour, public interfaces and types stay as they are; that no new layer and no new dependency may appear; and that the answer lists for each removal what went, why it was needless, why it is safe, and what was left and why. For a test file also: delete no test, break no source to try one, and list each candidate with its mark, the test that takes its place, and the break that would prove it.
- A helper that brings nothing back gets one more try. Then the file is yours, or it is named as open.

After each file run its tests.

## 5. Tests that shall go

Only when all helpers are done and nobody else writes or tests, one after the other, by you:

1. Read `<programming>/references/junk-tests.md`. Give each test in question its mark and its kind.
2. Prove it the way the list says for this kind. Where that is a break in the code: `node <programming>/scripts/mutation-proof.mjs --file <source> --find <text> --replace <text> --test 'candidate=<command>' --test 'keeper=<command>'`. The keeper is the test that is said to do the same work; without one, the candidate alone must stay green.
3. A proof that failed or was not made means the test stays. So does the only one that turns red, whatever its name.
4. When the last user of a door that exists for tests is gone, the door goes too.

## 6. Check

| Check | Passes when |
|---|---|
| Tests from step 2 | all pass |
| All tests of the project | only those of the list "red before" fail, with the same message |
| Types and `code_diagnostics` | nothing new |
| Lint | no errors |
| Security scan, if the project has one | nothing new |

What does not exist in this project is `none`, not "passed". Then read the whole difference with one question for each removed piece: who could have relied on it? Look at errors, side effects, order, empty input, and names that are used through strings.

## 7. When something fails

Find the one removal that did it, take back only that, and write down why it was needed. After three failures in one file restore the file and report it. Do not carry on trying.

## Report

```text
Files: <number>, from <branch difference | list>
Held by: <tests that were there>, <tests added>
Red before: <test>: <message>, or none
Tests: <test>: <repaired | merged | deleted>, <kind>, <the test that does its work, or why none is needed>, <proof>
Removed: <file>: <what> -> <what takes its place, or nothing>
Left on purpose: <file:line>: <why>
Checks: <each with its result>
Lines: <before> -> <after>; dependencies: <change>
Open: <debt marks, files that were too risky, things seen elsewhere>
```

## Never

- mix it with new functions or a rebuilding of the architecture
- call a different algorithm an "optimization"; if it needs a proof, it is a change of its own
- remove a comment that says why
- delete a test for its name, because it is slow, or because it is red
- say "passed" about something that did not run
