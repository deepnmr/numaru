# Antigravity CLI (`agy`)

Key `agy`, alias `antigravity`. The store is `~/.gemini/antigravity-cli`; give a copy elsewhere with `--root`
(the folder itself, or one that holds it as `antigravity-cli/` or `.gemini/antigravity-cli/`).

| In the store | What it is |
|---|---|
| `conversation_summaries.db` | The catalog: table `conversation_summaries` with `conversation_id`, `title`, `step_count`, `last_modified_time`, `workspace_uris` (a JSON list of `file:` addresses), `agent_name` and `parent_conversation_id`. Table `conversation_parents` can name parents too |
| `brain/<id>/.system_generated/logs/transcript_full.jsonl` | One step per line. `type` says what it is, `content` holds the text, `created_at` the time; `source`, `status` and `step_index` are there too. `transcript.jsonl` beside it is a shorter form and is read when the full one is missing |
| `conversations/<id>.db` | Binary records of the product; the finder leaves them alone |
| `antigravity-oauth-token` | The login. Never open or print it |

## What the finder makes of it

- `path` is the transcript, or the catalog when the steps are gone. Then the title stands in for the prompt.
- `created_at` is the time of the first step, `updated_at` the last change in the catalog, `cwd` the first
  workspace, and `usage.step_count` the number of steps. The model is not recorded.
- A step of type `USER_INPUT` is a prompt. The request stands inside `<USER_REQUEST>`; the time and changed
  settings that the product adds behind it are left out of the previews and of the search.
- A helper has `parent_id` and, as `agent`, its kind (`explorer`, `librarian`). Its task comes as a
  `SYSTEM_MESSAGE` from the parent conversation, and the finder shows it as its first prompt.
- A conversation that exists only under `brain/` is listed as well.

Useful step types when you read a transcript: `USER_INPUT`, `PLANNER_RESPONSE` (the model; `content` may be
empty when it only called tools), `GENERIC` (results of tools), `SYSTEM_MESSAGE`.

```bash
node <this skill>/scripts/sessions.mjs list --platform agy --from 7d
node <this skill>/scripts/sessions.mjs tail --path ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl
```
