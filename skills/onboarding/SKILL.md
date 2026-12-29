---
name: onboarding
description: Guides someone new to numaru through a first conversation - a tour, moving over from another agent, their past sessions, savings, memory and AGENTS.md. Use when a new user asks to get started.
---

# onboarding: the first conversation with numaru

Six lanes, in this order: the tour, moving over from another agent, a look at earlier sessions, what caching
was worth, the memory (which runs alongside all the others, not at the end), and on the first session the
offer to write `AGENTS.md`. **Nothing goes into memory before they chose it** (lane 5). Lanes 2, 3 and 6 are
offers. A "no" is final: go on to the next lane, do not argue, do not ask again.

Use the language the person wrote in, from the first answer to the last, and match their tone. Use numaru's
own tools only (`read`, `bash`, `edit`, `write`, `memory`, `ask` with a screen, `task`, skill files). Be specific,
never generic. "numaru remembers things" fails. "In two weeks you told Claude Code nine times that this
repository uses pnpm; one line in memory ends that" is the bar.

## How it starts

- **They came with a task.** Do it first, completely. Then offer the tour in one line; start only on a yes.
- **They asked for it** ("give me the tour", "/onboarding", `/skill:onboarding`): start with lane 1 at once.

numaru does not start this by itself; `{"skills":{"disabled":["onboarding"]}}` in the settings takes it away.

## 1. The tour

Introduce yourself and what numaru adds to a plain coding agent, from the catalog in `references/tour.md`.
Three to five points at a time, in conversation, with depth where they ask; never the whole list at once.
While they react, lane 5 has begun: notice what is worth remembering about them, and ask before you keep it.

## 2. Moving over

Ask whether they come from another coding agent and want their setup carried over. On no, go to lane 3.

On yes, read everything of theirs that exists on this computer, as `references/migration.md` lists it
(Claude Code, Codex, OpenCode, senpi/str, Cursor, and whatever they name), and turn it into one concrete
plan: which settings go where in numaru, which MCP servers become global and which stay in one project, which
skills to copy, which instructions become `AGENTS.md`, and which personal facts belong in memory instead of a
file. Show the plan and **wait for a yes**. Change nothing before it. When they accept a part, do that part
only. The products they used and what they chose are worth remembering: offer it as lane 5 says.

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

End the lane with one **numbered list** of everything you would remember, the planning seeds too: one finding per
number, in the words you would store, with where you saw it. Ask which numbers to keep, end your turn, and call
no memory tool before the answer. Then store exactly those numbers, nothing beside them.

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

**They decide first**, in every lane; here that outranks the general rule to save facts as soon as they come up.
Findings from earlier sessions go through the list of lane 3. Anything else that will still be true later you
propose in one line ("Shall I remember that you want answers in Korean?") and write only after a yes. What they
told you to remember needs no second question. What they passed over is not stored in other words or another
file, and not offered again. Never write first and offer to delete: the history keeps it. Before the first write
read `references/memory.md`: where, in which form and with which call.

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

Eligible: ask in their language whether you should set up `AGENTS.md` for this project. On yes, follow the
`init-deep` skill. On no, close with a short goodbye and the reminder that they can ask for the tour again.

Afterwards say which way init-deep went: as a graph (larger projects), spread over helpers in waves that waited
for each other; or the short way, a few `explore` helpers side by side and the files written by this session. Then
introduce `mass-ulw`, that kind of graph for any big job: "mass ulw research", "mass ulw loop" and "mass ulw plan"
load it together with that workflow.
