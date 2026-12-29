# When two rounds have failed

Two failed rounds in a row mostly mean that the cause sits in a kind of place you have not thought of yet. A third guess from the same picture costs more than three fresh pictures. The same holds after about two hours on one failure, whatever the count. After one failed round with new evidence, run one more round instead.

This is for a search for a cause that is stuck. To have finished work judged, use `review-work`.

## Ask three reviewers at once

One `task` call with three tasks, each with `agent: "review"` (read-only), so they run side by side and none of them changes a file. Every prompt starts with the same context, written out in full: the failure, the smallest reproduction, every hypothesis tried with the observation that ruled it out, and the evidence so far with `file:line`. Then each gets one angle:

1. **Too plain to notice.** What would someone new see in half a minute? A typo, an off-by-one, the wrong name or constant or import, a stale cache, the wrong file edited, the wrong process or instance looked at, tests that run other code than the program, `src/` changed while `dist/` runs. Ask for three causes, most likely first, each with one sentence on why the evidence fits it.
2. **A boundary.** What if the code you read is right and the fault is between it and something else? A library that does not do what its documentation says, middleware or a proxy that changes the request or the answer, settings read at build time and not at run time, the order in which modules load, two versions of one library, native code built for another libc, another protocol or TLS version than you think. Ask for three causes, each naming the boundary and the promise that may be broken there.
3. **An assumption that is false.** Which five things that the current hypotheses rely on could be untrue? For each: the smallest runtime check that would show it, and what that check shows when the assumption holds and when it does not. At least one check must settle the question.

Wait for all three before you go on.

## Put the answers together

Do not take the first cause of one reviewer.

1. Agreement: causes that two or three of them name. Two different angles that land on one cause are the strongest lead.
2. Disagreement: where they differ, more thinking does not decide; a runtime observation does. Each disagreement becomes a check for the next round.
3. Checks: take the decisive checks of the third reviewer as they are.
4. New hypotheses: at least three, from the agreement and from the disagreements, so that the next round's evidence also settles a disagreement.

Write it into `.debug-journal.md`:

```markdown
## Three reviewers, round <N>
- Asked at: <time>
- Too plain: <three causes, a line each>
- Boundary: <three causes>
- False assumption: <five assumptions, each with its check>
- Agreement: <cause> (plain + boundary), ...
- Next hypotheses: 1. <hypothesis>: <evidence to get> ...
```

Count failed rounds from zero again and go on with the new hypotheses.

## Two more failed rounds

Then stop. Tell the user the whole trace: every hypothesis, every observation, what the reviewers said and how you put it together, and what you would need to go further (access, a machine, a decision). Do not change code on a guess.
