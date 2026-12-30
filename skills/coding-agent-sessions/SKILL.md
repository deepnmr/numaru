---
name: coding-agent-sessions
description: Finds, searches and reads past sessions of coding agents on this computer (numaru, Claude Code, Codex, OpenCode, Antigravity and 24 more). Use to recall what an earlier session or helper did.
---

# Coding agent sessions

Before you answer from memory about earlier work, look it up. The finder below reads the local stores of 29
agent products, turns every session into one JSON shape and tells you why a session matched. The raw file
it names stays the evidence.

The finder is `node <this skill>/scripts/sessions.mjs`. It needs Node 22.19 or newer and nothing else; the
SQLite stores are read with `node:sqlite`, and nothing is written into or beside them. Every result carries the
full commands that read it.

## 1. Pick the store

If the product is unknown, start with `references/all-platforms.md` and omit `--platform` to search all stores.
Use the same guide for products without a dedicated page below.

| If the user names | Read first |
|---|---|
| numaru, mitdol, senpi/str, oh-my-pi (`omp`), gajae-code (`gjc`) | `references/pi-family.md` |
| Codex CLI | `references/codex.md` |
| Claude Code and Claude Desktop | `references/claude.md` |
| OpenCode | `references/opencode.md` |
| Antigravity CLI (`agy`) | `references/agy.md` |

For a session of numaru in this workspace, the `session_history` tool reads the same files with secrets
masked; prefer it when only numaru sessions matter and the workspace is trusted. The finder covers all
products, all folders and the helpers of other products.

## 2. Search wide, with several wordings

Without an exact path, start with the finder. A vague memory ("that OpenCode bug", "when did we fix the
login") is not one query: write 3 to 6 short lanes first. Use product names and aliases, repository and
package names, the exact error text, issue, PR or session ids, the user's own language next to English, and
likely verbs (fix, review, plan, deploy, merge). Pass them together with repeated `--query`; each hit then
says in `match_reasons` which wording found it.

```bash
node <this skill>/scripts/sessions.mjs list --limit 20
node <this skill>/scripts/sessions.mjs find "commit" --from 7d --platform numaru --platform opencode
node <this skill>/scripts/sessions.mjs find --query "opencode bug" --query "fix opencode" --include-subagents
node <this skill>/scripts/sessions.mjs tail --path <path of a result>
node <this skill>/scripts/sessions.mjs read <session-id or prefix> --platform claude   # every event, can be megabytes
```

## 3. Split a broad question into lanes

When one batch is not enough (months of history, many repositories or products, "what happened with X"),
split it by wording, by repository or `--cwd`, by product or `--model`, and by time window. Give independent
lanes to helpers with `task` (read-only `explore` helpers run side by side), or start several finder calls at
once with `bg_run`. Merge the candidates by `platform` and `id`, then read the most likely ones.

## 4. Read before you summarize

Look at the ends first: `tail --path <path>` (the `tail_hint`) gives the newest events (how it ended), `head`
the oldest (what was asked). Both open only that file and read 32768 bytes; `--max-bytes` asks for up to
1048576. Only whole lines come back, each with its `byte`; `range` and `truncated` say what is missing. With an
id instead of `--path` the stores are scanned for it first.

`read` (the `detail_hint`) returns the session, its first and last prompt in full, **every** event and a
`subagents` list with each helper. That can be many megabytes: use it for short sessions or for the helpers.
For exact quotes, tool calls and claims open the raw `path`: the finder normalizes, the file is the truth.

## What a result holds

| Field | Meaning |
|---|---|
| `platform` | Store key: `codex`, `claude`, `numaru`, `senpi`, `oh-my-pi`, `gajae-code`, `mitdol`, `opencode`, `openclaw`, `droid`, `amp`, `gemini`, `kimi`, `qwen`, `codebuff`, `roo-code`, `kilo-code`, `cline`, `kodu`, `cursor-cli`, `aider`, `kilo-cli`, `hermes`, `goose`, `crush`, `zed`, `kiro`, `aside`, `agy` |
| `id`, `path` | Session id (or one made from the file name) and the raw file or index |
| `cwd`, `created_at`, `updated_at` | Working folder and ISO times, when the store has them |
| `provider`, `model`, `usage` | Model and token or cost figures, when the store has them |
| `first_user_message`, `last_user_message` | First and last prompt, cut at 300 characters; a helper's first one is its task |
| `parent_id`, `agent`, `links` | Parent session and label of a helper; `null` for a main session. A numaru helper also has `owner` (its graph or team) and `links`: `[{ platform, id, path }]` of the session that started it, `path` `null` when that file is gone |
| `subagent_count` | Helpers started from it |
| `tail_hint`, `detail_hint` | The commands that show its newest events, and all of it |
| `match_reasons` | Search only: `query`, `platform`, `field`, `snippet` of each match |

`field` is `user_message` when the match is a prompt in the middle of a session, one that neither preview shows.
`search` prints `queries` (each query with its own hits) and `results` (all queries merged, each session once).

## Filters

`--platform` (once per product; aliases such as `nmr`, `pi`, `omp`, `gjc`, `cursor`, `antigravity` work; commas are refused),
`--root <folder>` (another store, repeatable), `--from` and `--to` (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `today`,
`yesterday`, `7d`; compared in UTC; a session without a readable time always passes), `--cwd` and `--model`
(parts of the text, any case), `--limit` (default 20), `--workers` (files read at once, default four per
processor between 8 and 64) and `--include-subagents`.
Without `--platform` every store is scanned at once. Each one looks only at its fixed folders first and gives
up at once when they are missing, so the wide search stays cheap. At most the 2000 newest files of a product
are opened. Stores that only count usage (Copilot telemetry, Mux, usage caches of the Antigravity editor, Synthetic, Cursor's
usage CSV) are left out on purpose: they cannot show what the user asked.

## Helpers and child sessions

`list` and `find` show main sessions only and count their helpers in `subagent_count`. Add
`--include-subagents` when the question is whether some work was ever done: delegated work often lives only
in a helper's transcript. `read` on a main session lists all its helpers; `read` on a helper id shows that
helper's own events. Where each product keeps the link is on its page.

## When something is missing

| Missing | Do |
|---|---|
| numaru sessions | They are in `~/.numaru/agent/sessions`; with another `NUMARU_HOME` set that variable or pass `--root <home>/.numaru/agent` |
| Codex | Set `CODEX_HOME` or pass `--root <folder>/.codex` |
| pi-family products | Pass the agent folder of a custom `PI_CODING_AGENT_DIR` (or the product's own variable) with `--root` |
| OpenCode | Pass the data folder with `messages/` and `parts/`, often `~/.local/share/opencode` |
| Claude | Pass a config folder other than `~/.claude` with `--root` |
| Aider and other per-project stores | Pass the repository with `--root` |
| A date filter drops sessions | Times are compared as UTC instants; without a time the file's change time counts |
| It is slow | Narrow with `--platform`; the other filters work on what the scan found. Never pass the whole home as `--root` |

## Use it when

Any request to find, read or inspect an earlier session of any agent, including plain recall ("what did I do
a few days ago", "did we already migrate X", "when did I fix Y"). `--from 7d` stands for "a few days ago".
