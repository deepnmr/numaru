# numaru and the other products on the pi session format

numaru runs on the mitdol engine, and mitdol writes the session format of pi. senpi (str), oh-my-pi and
gajae-code write it too. One reader serves them all; each product keeps its own key so that a search can be
narrowed to one of them.

| Key | Aliases | Home folder | Session files |
|---|---|---|---|
| `numaru` | `nmr` | `~/.numaru` (or `$NUMARU_HOME`) | `agent/sessions/<folder>/<time>_<uuid>.jsonl`, helpers in `workers/<id>/session/*.jsonl` |
| `mitdol` | - | `~/.mitdol` | `agent/sessions/<folder>/<time>_<uuid>.jsonl` |
| `senpi` | `pi` | `~/.kbsi`, `~/.omo`, `~/.senpi`, `~/.pi` | `agent/sessions/<folder>/<time>_<uuid>.jsonl` |
| `oh-my-pi` | `omp`, `ohmypi` | `~/.omp` | same layout |
| `gajae-code` | `gjc`, `gajae` | `~/.gjc` | same layout |

`<folder>` is the working folder with its separators turned into dashes, for example
`--home-me-project-numaru--`. Besides the home folder each product is also looked up in:

- named profiles: `<home>/profiles/<profile>/agent/sessions/`,
- `$XDG_DATA_HOME/<app>/sessions/` and `$XDG_DATA_HOME/<app>/profiles/<profile>/sessions/`, where `<app>` is
  `senpi`, `omp`, `gjc` or `mitdol` (that layout has no `agent/` level),
- every `--root`, which must then be the agent folder itself (the one that holds `sessions/`).

The same session found under two homes (a copy after a move, for instance) is reported once; the record that
knows a parent or a label wins.

## What the lines say

The first line is the header: `{"type":"session","version":3,"id":...,"timestamp":...,"cwd":...}`. A session
made by fork or clone also names `parentSession`, the file it came from. Then follow, linked by `id` and
`parentId` into a tree:

- `model_change` with `provider` and `modelId`, and `thinking_level_change`,
- `message` with the provider's message in `message`: `role`, `content`, and for answers `usage` with
  `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens` and `cost.total`,
- `custom` entries of extensions, for numaru for example `layer:numaru:memory`, and `session_info` with the
  name the user gave the session.

The finder takes the first `cwd`, `provider` and `modelId` it meets, the last time stamp as `updated_at`, every
user prompt for search, and the last value of each usage figure.

## numaru helpers

Helpers of graphs (`workflow`) and teams (`team_create`) run in processes of their own. Each has a folder
`~/.numaru/workers/<w-id>/` with `record.json` (title, prompt, folder, agent, category, owner) and its session in
`session/`. The finder reports such a helper with `id` = the worker id, `agent` = its agent or category,
`first_user_message` = title and prompt, `owner` = `graph:<run>:<node>` or `team:<run>:<member>`, and
`parent_id` = the session that started it, so `read <main session>` lists them. Records written before numaru
2026.12.29-12 do not name that session. There `parent_id` is the owner; find such helpers with
`--include-subagents` and a `--query` on the title.

Helpers started with `task` run inside the session that started it and keep no transcript of their own; what
they returned is in the parent's transcript as the result of the `task` call.

## Other files next to the sessions

`settings.json`, `models.json` and `auth.json` in the agent folder describe the setup; for numaru the layer's
own settings are in `agent/layer-data/numaru/settings.json`. Never print `auth.json`.
