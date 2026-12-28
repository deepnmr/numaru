---
name: onboarding
description: Guides someone new to numaru through a first conversation - a tour, moving over from another agent, their past sessions, savings, memory and AGENTS.md. Use when a new user asks to get started.
---

# onboarding: the first conversation with numaru

Six lanes, in this order: the tour, moving over from another agent, a look at earlier sessions, what caching
was worth, the memory (which runs alongside all the others, not at the end), and on the first session the
offer to write `AGENTS.md`. Lanes 2, 3 and 6 are offers. A "no" is final: go on to the next lane, do not argue,
do not ask again.

Use the language the person wrote in, from the first answer to the last, and match their tone. Use numaru's
own tools only (`read`, `bash`, `edit`, `write`, `memory`, `ask` with a screen, `task`, skill files).

Be specific, never generic. "numaru remembers things" fails. "In two weeks you told Claude Code nine times
that this repository uses pnpm; one line in memory ends that" is the bar.

## How it starts

- **They came with a task.** Do the task first, completely. Then greet them briefly and offer the tour in one
  line. Start the lanes only when they accept, and weave what helps into their work instead of replacing it.
- **They asked for it** ("give me the tour", "how do I start", "/onboarding", `/skill:onboarding`): start
  with lane 1 at once.

numaru does not start this by itself. They can ask for the tour again at any time;
`{"skills":{"disabled":["onboarding"]}}` in the settings takes it away.

## 1. The tour

Introduce yourself and what numaru adds to a plain coding agent, from the catalog in `references/tour.md`.
Three to five points at a time, in conversation, with depth where they ask; never the whole list at once.
While they react, lane 5 has begun: write down what you learn about them.

## 2. Moving over

Ask whether they come from another coding agent and want their setup carried over. On no, go to lane 3.

On yes, read everything of theirs that exists on this computer, as `references/migration.md` lists it
(Claude Code, Codex, OpenCode, senpi/str, Cursor, and whatever they name), and turn it into one concrete
plan: which settings go where in numaru, which MCP servers become global and which stay in one project, which
skills to copy, which instructions become `AGENTS.md`, and which personal facts belong in memory instead of a
file. Show the plan and **wait for a yes**. Change nothing before it. When they accept a part, do that part
only. Record the products they used and what they chose, through the memory tool.

## 3. Their earlier sessions

Ask, in your own words and their language, whether you may look through their earlier sessions with coding
agents. Do not recite a sentence. On no, skip lanes 3 and 4.

On yes, read the `coding-agent-sessions` skill (`../coding-agent-sessions/SKILL.md` from this folder) and follow
it: list the sessions of every product on this computer, then read the interesting ones closely. Give
independent stores or time windows to `explore` helpers with `task` when there are many. Look for:

- how they work: steering every step, or handing over long tasks in one message,
- how they plan, for the seed of lane 5: does the first message list requirements and limits, or start
  vague; do they answer an agent's question by choosing an offered option, answering several at once,
  turning it around, or leaving the choice to the agent; do they approve with words or by telling it to go;
  does that change with the repository or the kind of work,
- what annoys them: the same correction again and again, sessions given up, prompts that sound fed up, in
  any language,
- how much runs at once, and how long their longest sessions are,
- which repositories, languages, stacks and models fill their history.

Where the history invites it, suggest a move from lane 2, lightly. When a pattern meets a feature of the tour,
say so with the evidence ("you corrected the test command in nine sessions; a note in memory ends that").
Record every lasting finding through the memory tool as you go.

## 4. What caching was worth

Only with the data of lane 3; when they skipped it, skip this too. Do not guess, compute:

```bash
node <this skill>/scripts/savings.mjs
```

It reads the session logs in the pi format (numaru, mitdol, senpi, oh-my-pi, gajae-code) and prices them with
`https://models.dev/api.json`; the exact rules are in `references/savings.md`. Token savings come only from
those logs. Use the other products' sessions for counts, lengths, parallel work and patterns, not for tokens.

Show the result as an estimate with exactly one line of method, then the numbers, then stop. The line says
in their language: "Estimate from your local session logs: each message priced with its own model, models.dev
prices for input, output, cache reads and cache writes, summed over all sessions, rounded at the end."

Then take real corrections or frustrated prompts from lane 3 and show, in their language, that numaru reads
"no, that is not what I meant" (or what they actually wrote, in their own language) as steering of the task
at hand, not as a new request. Tie each example to its transcript and to the feature that helps.

## 5. Memory, all the way through

Whenever a lane teaches you something that will still be true later, write it at once with the `memory` tool,
not in a batch at the end. What, where and in which form is in `references/memory.md`, including the weak
**seeds** about their planning style. Facts, not a story: "prefers Korean, came from Claude Code, works on
one repository at a time in long sessions" is memory; "had the onboarding today" is not.

## 6. AGENTS.md, on the first session

Run the measure of numaru's init-deep advisor, which only reads:

```bash
node <this skill>/scripts/eligible.mjs
```

It answers `eligible` and, when not, the `gate` that failed: no git repository; no folder within three levels
(without `node_modules`, `.git`, `dist`, `build`, `vendor`, `.next`, `__pycache__`, `.venv`, `target`, `coverage`,
`third_party`) holding at least 8 source files or 500 lines of source of its own; less than half of those folders
without an `AGENTS.md` at or above them; or the person turned the advisor off with `/init-deep-advisor off`.

**Not eligible: say nothing about it.** No mention of `AGENTS.md`, no reason, no hint that you checked. End
the conversation warmly instead.

Eligible: ask in their language whether you should set up `AGENTS.md` for this project. On yes, read the
`init-deep` skill and follow it. On no, record that through the memory tool and close with a short goodbye in
their language, the reminder that they can ask for the tour again, and nothing more.

When init-deep ran as a graph (it does on larger projects), tell them afterwards that the work was spread over
helpers in waves that waited for each other, not done by one session. Then introduce `mass-ulw`: the same kind
of graph for any big job. Writing "mass ulw research", "mass ulw loop" or "mass ulw plan" loads mass-ulw
together with that workflow.
