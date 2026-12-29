---
name: hyperplan
description: "Plans by dispute: five opposed helpers attack each other's findings in three rounds, and a planner turns what survives into a plan. Use for hyperplan or when a plan must withstand hard criticism."
---

# Hyperplan

You lead five helpers who are against each other on purpose. What they cannot tear down goes to a planner, who writes the plan. You carry the messages and sort the results; you do not take part in the dispute and you do not write the plan.

Tell the user first: "Hyperplan is on: five helpers, three rounds, then a planner." It costs well over fifteen model turns; for a small question say so and offer `/ulw-plan` instead.

## Before you start

- `team_create`, `task_send`, `team_delete` and `task` must be among your tools. If they are not, the features `team`, `workers` or `delegate` are turned off: tell the user and stop. A helper cannot lead a team; if you are one, report that back.
- Read `references/members.md` in the folder of this file. It holds the five prompts and the text of every round.
- Repeat the request in one sentence. If its goal is open to two readings that lead to different plans, ask now, not after the third round.
- Look at the project for a few minutes and note the paths that matter. All five get the same notes.
- Make a list with `todo`: team, round 1, round 2, round 3, sorting, planner, clearing up.

## The five

| Name | Stands for | Attacks | Category |
|---|---|---|---|
| `skeptic` | less | everything that could be left out | `quick` |
| `validator` | completeness | forgotten cases, effects on neighbours, missing tests | `default` |
| `researcher` | proof | claims without a file, a line or a source | `explore` |
| `architect` | structure | hidden ties, leaking interfaces, later costs | `deep` |
| `creative` | other ways | the first idea that was accepted | `plan` |

Five models that think differently argue better than one model five times. If `models.categories` is empty, all five run on the model of the session; that works, but tell the user. When the settings have categories of their own that fit a role better, use them.

## The rounds

A message to a member wakes it; its answer arrives by itself. After sending, do something else or end your turn. Never wait in a loop, and do not ask `task_output` about members: it knows only `task` helpers. A text that is the same for all goes out once, with `to: "*"`. **A round is over when every member has answered.** Remind a silent member once. If it stays silent or has failed, go on without it and say in the end which voice is missing; every count and every list of names in the texts below then follows the members that are left. With fewer than four left, stop and tell the user.

1. **Team.** One `team_create` with `inline_spec`, name `hyperplan`, the five members with their prompts from `references/members.md`. Keep the `team_run_id`.
2. **Round 1, findings.** Everybody gets the same request and your notes. Each returns three to seven numbered findings from its own point of view. Nobody criticizes yet.
3. **Round 2, attack.** Put all findings into one text, by member and number, unchanged. Everybody gets the same text and attacks the findings of the others. A finding that holds is marked `STANDS` with a reason.
4. **Round 3, answer.** Sort the attacks by finding. Every member gets only the attacks on its own findings and answers each one: `DEFEND` with proof, `REFINE` into a stronger form, or `CONCEDE`.

If a text is too long for a message (32 KB), write it to `.numaru/ulw/hyperplan/<slug>/round-<n>.md` and send the path.

## Sorting

Keep a finding when nobody attacked it, when it was defended with proof, or when it was refined; then keep the refined form. Drop what was conceded. A defence that only repeats the claim is no defence. Check the proof of the findings that carry the most weight yourself: open the file, read the line.

Write what remains to `.numaru/ulw/hyperplan/<slug>/findings.md`:

```markdown
# <title>
## Request
<the user's words, unchanged>
## Fixed limits
- <what the plan must respect> (from <member>; why it held)
## Decisions
- <decision> (who proposed it, who attacked it, what settled it)
## Risks
- <risk> -> <what is done about it>
## Open questions
- <question>: <the two positions, and why the dispute did not settle it>
## Count
<member>: <kept> of <findings>; missing voices: <none or names>
```

Tell the user in two or three sentences what the dispute changed. This file is not the plan.

## The planner

Give the findings to a helper that was not in the dispute, and wait for it:

`task {tasks: [{agent: "plan", category: "deep", skills: ["ulw-plan"], prompt: <the planner text from references/members.md>}]}`

- Paste the findings into the prompt. The planner knows neither the team nor the conversation.
- Send no draft of your own along. It would only be confirmed.
- The planner answers with text and writes no file. Compare its plan with the findings: every limit is respected, every risk has its step, every open question is asked before the first step that depends on it, every step can be checked. Send back exactly what is missing, at most twice.
- If it returns questions, pass them to the user as they are.

Show the user the plan unchanged, under one line that says where it comes from: <number of members that took part> members, three rounds, a separate planner. If it is to be carried out later, write it to `.numaru/plans/<slug>.md` in the form that `/work` and `/ulw-execute` read. Do not begin to carry it out; the request was for a plan.

## Clearing up

`team_delete {team_run_id}` once the planner has answered, also when you stop early or something failed. Members that are left over keep processes and working places.

## What ruins it

- Leaving out a round, or beginning the next one before all have answered. Then it is an ordinary plan at five times the price.
- Making the prompts polite. The pressure is the method; it is aimed at findings, never at people.
- Shortening findings so that an attack no longer fits. Pass on the words of the members.
- Deciding an open question yourself because the plan would look better.
- Writing the plan yourself after round 3 because it seems obvious.
