# OpenCode

## The quick way: its own index

When no `--root` is given the finder asks OpenCode first, as you would by hand:

```bash
opencode db path
sqlite3 "$(opencode db path)" "select id, title, directory, time_updated from session order by time_updated desc limit 20"
opencode session list --max-count 100 --format json
```

1. `opencode db path` names the database (otherwise `~/.local/share/opencode/opencode.db`, or
   `%APPDATA%\opencode\opencode.db`). Its `session` table is read directly: up to 50000 rows that are not
   archived, newest first, with title, folder, times, cost, token counts, model, `parent_id` and `agent`.
   An older table without the last two columns is read with up to 2000 rows.
2. When that gives nothing, the 100 newest sessions from `opencode session list` in JSON.
3. Only when both give nothing, or when `--root` names a store, are the files read.

Each call to `opencode` may take 8 seconds at most. The index holds titles, not prompts: a search finds a
session by its title, folder or id, and `read` then gives the title as its prompt. For the words of the
conversation, open the files below or ask OpenCode to export the session.

## Child sessions

Helpers are ordinary rows of `session`: `parent_id` names the parent (empty for a main session) and `agent`
the helper (`explore`, `plan`, ...). Their titles often end in `(@<agent> subagent)`. Tens of thousands of
child rows are normal.

```bash
sqlite3 "$(opencode db path)" "select id, agent, title from session where parent_id='<parent-id>' order by time_created"
```

In the file store the same link is `parentID` in `storage/session/<project-hash>/ses_*.json`.

## The files

Their layout changed between versions. Looked up in `$OPENCODE_HOME`, `~/.opencode`,
`~/.local/share/opencode`, `%APPDATA%\opencode` and every `--root`:

- `messages/ses_*/*.json`: one file per message with `sessionID`, `role`, `time.created`, `agent`,
  `model.providerID`, `model.modelID` and `path.cwd`,
- `parts/<message-id>/*.json`: the parts of a message, among them its text and context that compaction
  inserted,
- `storage/session/<project-hash>/ses_*.json`: session records with `id`, `parentID`, `title`, `directory`
  and `time.created` / `time.updated`; their messages and parts lie in `storage/message/` and `storage/part/`.

To rebuild a conversation, join messages and parts by message id and order them by `time.created`. Say so
when a part was inserted by compaction: it keeps the thread, but the user did not write it.
