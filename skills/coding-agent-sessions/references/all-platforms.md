# Every store the finder knows

Keys: `codex`, `claude`, `numaru`, `senpi`, `oh-my-pi`, `gajae-code`, `mitdol`, `opencode`, `openclaw`, `droid`,
`amp`, `gemini`, `kimi`, `qwen`, `codebuff`, `roo-code`, `kilo-code`, `cline`, `kodu`, `cursor-cli`, `aider`,
`kilo-cli`, `hermes`, `goose`, `crush`, `zed`, `kiro`, `aside`, `agy`.

Each store looks only at the places below and stops when they are missing. Add others with `--root`; for
most stores a root may be the store folder itself or a folder that contains it under its usual name.

| Product | Where (macOS, Linux) | Windows |
|---|---|---|
| numaru, mitdol, senpi, oh-my-pi, gajae-code | see `pi-family.md` | `%USERPROFILE%\<home>\agent` |
| Codex | `~/.codex`, or `$CODEX_HOME` when set | `%USERPROFILE%\.codex`, or `%CODEX_HOME%` |
| Claude | `~/.claude` only | `%APPDATA%\Claude` and `%USERPROFILE%\.claude` |
| OpenCode | `~/.local/share/opencode`, `~/.opencode`, `$OPENCODE_HOME` | `%APPDATA%\opencode`, `%USERPROFILE%\.opencode`, `%OPENCODE_HOME%` |
| OpenClaw | `~/.openclaw/agents/*/sessions`, `~/.openclaw/sessions`, `~/.openclaw/session-backups` | `--root` |
| Factory Droid | `~/.factory/sessions/*/*.jsonl` with the model and token use in `*.settings.json` | `--root` |
| Amp | `~/.local/share/amp/threads/T-*.json` | `--root` |
| Gemini CLI | `~/.gemini/tmp/*/chats/*.json` | `--root` |
| Kimi | `~/.kimi/sessions/*/*/wire.jsonl` (prompts are `TurnBegin` events) | `--root` |
| Qwen Code | `~/.qwen/projects/*/chats/*.jsonl` | `--root` |
| Codebuff | `~/.config/{manicode,manicode-dev,manicode-staging,codebuff}/projects/*/chats/*/chat-messages.json` | `--root` |
| Roo Code, Kilo Code, Cline | VS Code `globalStorage/<extension>/tasks/*/api_conversation_history.json` | the same under `%APPDATA%\Code` |
| Kodu | VS Code `globalStorage/kodu-ai.claude-dev-experimental/db/Azad.db` | the same under `%APPDATA%\Code` |
| Cursor CLI | `~/.cursor/chats/*/*/store.db` (the request inside `<user_query>`) | `%USERPROFILE%\.cursor\chats` |
| Aider | `.aider.chat.history.md` up to two levels below `~/local-workspaces` and `~/indent`; one session per "aider chat started at" block | `--root` |
| Kilo CLI, Hermes, Goose, Crush, Zed | `~/.local/share/kilo/kilo.db`, `~/.hermes/state.db`, `goose/sessions/sessions.db`, `~/.local/share/crush/crush.db`, `Zed/threads/threads.db`; a database of another shape gives nothing | `--root` |
| Kiro | `~/.kiro/sessions/cli/*.json` with its prompts in the `*.jsonl` of the same name; without a prompt nothing is reported | `--root` |
| Aside (browser agent) | `~/.aside/u/*/sessions/<date>_<id>/messages.jsonl`, joined with the `sessions` table of the user's `state.db` (title, parent, folder, model, times); `agents/*/sessions/` holds hard links to the same files and is skipped | `--root` |
| Antigravity CLI | `~/.gemini/antigravity-cli`: `conversation_summaries.db` and the steps under `brain/<id>/`; see `agy.md` | `%USERPROFILE%\.gemini\antigravity-cli` |

The VS Code extensions are Roo Code `rooveterinaryinc.roo-cline`, Kilo Code `kilocode.kilo-code` and Cline
`saoudrizwan.claude-dev`, under `~/Library/Application Support/Code/User/globalStorage/` on macOS and
`~/.config/Code/User/globalStorage/` on Linux.

## Left out on purpose

These keep numbers about use, not what was asked, so they are not session stores:

| Source | Why not |
|---|---|
| Copilot OTEL | telemetry rows with tokens, no prompts |
| Mux | `session-usage.json` buckets only |
| Antigravity editor | cached usage data, not chats; the conversations of its CLI are under `agy` |
| Synthetic | a provider label over another product's sessions |
| Cursor IDE usage CSV | accounting; the CLI chats are under `cursor-cli` |

## Helpers by product

| Product | The helper is | Its parent is | Its label is |
|---|---|---|---|
| Claude | `projects/<p>/<sid>/subagents/**/agent-<agentId>.jsonl` | the folder `<sid>` | `agentType` in `agent-*.meta.json` |
| Codex | a thread row with its own rollout | `thread_spawn_edges` or `source.subagent.thread_spawn.parent_thread_id` | `nickname (role)` |
| OpenCode | a `session` row or `storage/session/**.json` | `parent_id` or `parentID` | `agent` |
| Aside | its own `sessions/<date>_<id>/messages.jsonl` | `parent_id` in `state.db` | the child's `title` (its task) |
| Antigravity CLI | a row of the catalog with its own steps | `parent_conversation_id` or `conversation_parents` | `agent_name` |
| numaru | `workers/<w-id>/session/*.jsonl` | `session` in `record.json`; in older records only the run (`graph:...` or `team:...`) | agent or category in `record.json` |

## Databases stay untouched

A SQLite store in WAL mode gets a `-shm` and a `-wal` file beside it from every plain open, even a read-only
one. The finder avoids that: a store at rest is opened as unchanging, and one whose program was killed
(a `-wal` with content and no `-shm`) is copied into a temporary folder, read there, and the copy is removed.
When you query such a store yourself, do it on a copy.

## Work in parallel

All chosen stores are scanned at the same time, and within a store up to `--workers` files are read at once.
Each `--query` of one call is matched against the same scan, so five wordings cost one scan:

```bash
node <this skill>/scripts/sessions.mjs find --query "commit" --query "deploy" --workers 64
node <this skill>/scripts/sessions.mjs find --query "commit" --platform numaru --platform opencode --workers 64
```

Leave out `--platform` for the wide search; name products only when the user already knows where to look.

## How to work

1. Search all stores, with several `--query` wordings; add `--include-subagents` when the work may have been
   delegated.
2. Too many hits: add `--cwd`, `--model`, `--from` or `--platform`.
3. `head` and `tail` of the likely ones by their `path`; `read` for the helpers a session started.
4. Quote and conclude only from the raw `path`: what a tool did, what was said, what failed.

A preview is a pointer, not an answer. Never tell what happened in a session from the preview alone.
