# People, critique, debt

Good looks are half of design. This part asks for whom it is, whether they manage, and what was put off. It feeds the skills that plan, build and check; it replaces none of them and gives no approval.

`DP` is `LIB/designpowers`, with `LIB` as at the top of the skill: methods in `DP/skills/`, roles in `DP/agents/`. They are material for prompts to helpers, not installed agents. Skip anything in them about bridges to Figma, canvases, hooks or commands you do not have.

For every new or changed `DESIGN.md` read section 3 here. The others when their phase comes.

## State

`.numaru/frontend-design/state.md`, short lines with dates and paths: goal; decisions that stand; sources; people and their tasks; quality wanted; open questions; debt; where the proofs lie. Only what is proven or decided. It describes this project; do not carry its taste into another one.

## 1. Direction, before planning

For `/ulw-plan` or your own plan. Give the planner, in one block:

- the problem, for whom, what is out of scope, how one will know that it worked
- three to five people across the range of abilities: lasting (blind), passing (broken arm), of the moment (sun on the screen, a child on the arm) (`inclusive-personas`)
- principles, wanted feeling, and what it must not look like
- where direction is open: two or three options with what each costs in use and access (`design-debate`)
- what nobody knows yet, and how to find out (`research-planning`); models worth a look, what to take and what to leave (`inspiration-scouting`)

Then each task in the plan names whom it serves and how access is checked. Questions only the user can answer are listed as such, not guessed. Roles: `design-strategist`, `design-scout`, `inspiration-scout`.

## 2. While building

Each helper that builds gets `DESIGN.md`, this skill's name, the state file, and of these what applies:

| Topic | Asks for | In `DP/skills/` |
|---|---|---|
| order, contrast, targets | one thing leads the eye | `ui-composition` |
| states | rest, hover, focus, pressed, off, loading, empty, failed, done | `interaction-design` |
| motion | says what changed; has a calm version | `motion-choreography` |
| widths | break where content does; hold at 200% zoom | `responsive-patterns` |
| wishes of the user | theme, contrast, motion, text size | `adaptive-interfaces` |
| load on the mind | few things to remember, always a way back | `cognitive-accessibility` |
| words | final texts, helpful errors, same tone | `accessible-content` `voice-and-tone` |
| sameness | names instead of numbers, existing parts first | `token-architecture` `design-system-alignment` |

A helper that lacks a decision which users will feel stops and names it. Roles: `design-lead`, `motion-designer`, `content-writer`.

## 3. Judging what was built

First `/visual-qa`: pictures and numbers. Never judge without them. Then, about **the same** build:

1. *Critique* (`designpowers-critique`, role `design-critic`): does it do what `DESIGN.md`, the people and the principles say? Is it flat?
2. *Access* (role `accessibility-reviewer`): keyboard, screen reader, touch, motion, words, load on the mind. Each finding with who is affected and the exact repair.
3. *Ten rules of use* (`heuristic-evaluation`, role `heuristic-evaluator`): each main task step by step.
4. *People at work* (`synthetic-user-testing`): each person does each main task: managed, managed with trouble, stuck, and where.

Say of each finding whether it was tried or only concluded from a picture. If a real test with people is needed, plan it (`usability-testing`) and do not claim its result.

When findings disagree: safety and access, then the user's goal, then the people's tasks, then the design system, then taste. If the first two collide, ask.

Severe findings are repaired and checked again, or the user decides. No score outweighs a person who is stuck. Small ones may become debt. The result goes to `/review-work`, together with pictures and debt.

## 4. Debt and handover

Section 8 of `DESIGN.md` holds the debt: what, where, how bad, who is affected, repair, state. Debt in access needs the user's own yes. A severe fault is not debt; it is unfinished work.

For whoever goes on: decisions with reasons, parts and their states, paths of proofs, what is open (`design-handoff`). At the end of larger work, when the user wants it: what went well, how many rounds, what to do differently (`design-retrospective`).
