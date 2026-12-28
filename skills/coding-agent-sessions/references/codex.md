# Codex CLI

Codex keeps two things under `$CODEX_HOME` (default `~/.codex`):

- `state_*.sqlite`: one row per thread in `threads`, and `thread_spawn_edges` for threads that started others,
- `sessions/**/rollout-*.jsonl` and `archived_sessions/rollout-*.jsonl`: the event transcript of each thread.

Both are read; a thread found in both is reported once, and the search still sees every prompt of the rollout.

```bash
node <this skill>/scripts/sessions.mjs list --platform codex --limit 10
node <this skill>/scripts/sessions.mjs find --query "deploy" --query "token usage" --platform codex --workers 32
node <this skill>/scripts/sessions.mjs read <thread-id> --platform codex
```

`--from`, `--to`, `--cwd`, `--model`, `--root`, `--limit` and `--include-subagents` all apply.

## Threads that other threads started

A spawned thread is an ordinary row with a rollout file of its own. The link to its parent is found in
three places, used in this order:

1. `thread_spawn_edges(parent_thread_id, child_thread_id, ...)`, the table made for it.
2. `threads.source`: `cli`, `exec` or `vscode` for a thread the user started; JSON for the others. A plain
   string (`{"subagent": "review"}`) marks a built-in side thread without a parent; an object
   `{"subagent": {"thread_spawn": {"parent_thread_id": ..., "depth": ..., "agent_nickname": ..., "agent_role": ...}}}`
   marks a spawned helper, and helpers can spawn helpers.
3. Without the database: the first line of the rollout, `type: "session_meta"`, whose `payload` holds `id`,
   `cwd`, `model_provider` and the same `source` object.

The label of a helper is `nickname (role)`, for example `Tesla (explorer)`. Older databases lack the
`source` and nickname columns; their threads are still listed, only without labels.
