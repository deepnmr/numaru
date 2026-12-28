---
name: give-me-tips
description: Explains in depth a line numaru showed (a notice, status, Kibitzer recollection, fallback warning) or any numaru feature, from its source. Use when the user asks what a hint or feature means or does.
---

# give-me-tips: the engine room behind one line

numaru speaks to its user in short lines: a notice under the input, a word in the status bar, a
`recalled memory:` message in the conversation, a warning that the model changed, the one-line hint about
`AGENTS.md`. numaru has no rotating tips; these lines are its tips, and every one of them stands for a piece of
machinery. When the user asks about one ("what was that line", "what does Kibitzer do", "why did the model
switch"), explain that exact line or feature in depth, from the code, in the user's language and tone.

The bar: name the event that triggers it, the gates it passes, the numbers that bound it, the files it
lives in, and the order of the steps. "It reminds you of notes" fails. "Before each prompt and tool call it
ranks your notes against the last six prompts and eight tool texts, and only a note it has not judged yet
wakes a read-only second process, which may pass on at most two hints of 200 characters" passes.

## 1. Find the line in the live source first

Never explain from memory. The installed layer ships its own source; ask it:

```bash
node <this skill>/scripts/notices.mjs --find "<the line as the user quoted it>"
node <this skill>/scripts/notices.mjs --feature kibitzer
node <this skill>/scripts/notices.mjs
```

It prints JSON: `version` of the layer, `items` (each with `kind` notice, status, widget, message, command or
flag, the `file` and `line`, the `feature`, the `text` with code parts as `…`, and `pieces` of text a dynamic
line is built from), and `features` (each `on` or off by the `disabled` list, whether it runs in helpers too,
which settings the user `changed`, the `settings` in effect, and `thisProject` overrides). With `--find` the
best ten matches come first, ranked by `fit`. `--layer <folder>` reads another copy, for example a checkout.

When nothing fits, the line is the engine's (mitdol) and not numaru's: search the engine's `dist/` and
`docs/` (its README names the folder), or ask the user for the whole line.

## 2. Say what this user can see, and why

The source is everything numaru can say; this user sees less. Before explaining, check and tell them:

- the feature is off when its name is in `disabled`, and many have their own switch (`kibitzer.enabled`,
  `admin.updateCheck`, `memory.soul.editNotice`, `panel.enabled` or `--side-panel`, `screen.enabled`),
- notices and the status bar need a terminal: in `-p`, RPC or headless runs they go to the host program or
  nowhere, and some features (the update check, the init-deep advisor) do not run at all without a screen,
- helpers run with a smaller set of features (`inHelpers`), so they never show most of these lines,
- rests and limits: the update check looks at most once a day, the `AGENTS.md` hint at most once in seven
  days per project and not again at the same commit, Kibitzer passes notes on in at most two wakes per ten
  minutes. Find the exact rule in the code around the line.

Read `~/.numaru/agent/layer-data/numaru/settings.json` only through the script's summary; never print
`auth.json` or other secrets.

## 3. Read the code before you explain

Open the `file` at the `line`, walk back to the event that leads there (`api.on("...")`, a command, a timer)
and forward to what happens next. Read the settings schema of the feature for its limits and defaults.
Quote paths as `src/<folder>/<file>.ts` of the installed layer (`$PI_PRODUCT_LAYER`, else
`~/.numaru/releases/<version>/layer`). When the line and the code disagree, the code wins: say so and show
what it really does. Do not describe settings, numbers or steps you did not see in the code.

For the two lines asked about most, the pipeline is written out, with every number and path checked
against the source; still confirm it against the installed version before you rely on it:

| Line | Read |
|---|---|
| `recalled memory: …` in the conversation, "Kibitzer is waiting", "Kibitzer failed three times" | `references/kibitzer.md` |
| `Model fallback: a/b -> c/d (reason)`, a helper that answered with another model | `references/fallback.md` |

## 4. Tell it like a tour of the engine room

Somebody built something careful behind this one line; a flat summary betrays that. Lead with the cleverest
part (the race that had to be closed, the gate that keeps it quiet, the state that survives a restart), then
go through the mechanism in order: event, gate, limit, file, result. Concrete beats adjectives: name events,
settings, files and numbers. End with how the user controls it: the setting or command that tunes or ends it.

Answer in the user's language throughout, including the headings; keep code names, paths and settings as
they are. Cite the files you read in the answer.
