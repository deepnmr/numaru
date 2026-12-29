# Moving over from another coding agent

Read what exists, plan, wait for a yes, then change only the accepted parts. Never print keys or tokens:
mention that a setting holds one and carry it over by its variable name, never by its value.

## Where to look

| Product | Global | Per project |
|---|---|---|
| Claude Code | `~/.claude/settings.json` (permissions, env, model, hooks), `~/.claude/CLAUDE.md`, `~/.claude.json` (MCP servers per user and per project), `~/.claude/skills/`, `~/.claude/agents/`, `~/.claude/commands/` | `CLAUDE.md`, `.claude/settings.json`, `.mcp.json` |
| Codex | `~/.codex/config.toml` (model, approvals, sandbox, `[mcp_servers.*]`), `~/.codex/AGENTS.md`, `~/.codex/prompts/` | `AGENTS.md` |
| OpenCode | `~/.config/opencode/opencode.json` or `.jsonc` (model, `mcp`, `agent`, `permission`), `~/.config/opencode/AGENTS.md`, `~/.config/opencode/skills/`, `~/.config/opencode/agent/` | `opencode.json`, `.opencode/`, `AGENTS.md` |
| senpi / str and other pi products | `<home>/agent/settings.json`, `mcp.json`, `AGENTS.md`, `skills/`, `prompts/` (homes: `~/.kbsi`, `~/.senpi`, `~/.pi`, `~/.omp`, `~/.gjc`) | `AGENTS.md`, the product's project folder |
| Cursor | `~/.cursor/mcp.json` | `.cursor/rules/*.mdc`, `.cursorrules`, `.cursor/mcp.json` |
| Anything they name | ask where it keeps its settings | |

## Where it goes in numaru

| What | Goes to | How |
|---|---|---|
| Instructions for every project | `~/.numaru/agent/AGENTS.md` | `write`, after the yes; merge, do not stack duplicates |
| Instructions of a project | the project's `AGENTS.md` | The engine already reads `CLAUDE.md` and `AGENTS.md` of a folder: carry over only what is missing, or merge `CLAUDE.md` into `AGENTS.md` when they want one file |
| MCP servers for every project | `~/.numaru/agent/mcp.json` | `nmr mcp add <name> -- <command> <args>` or `nmr mcp add <name> --url <url>`; keys as `--env NAME='${VARIABLE}'`; then `nmr mcp list` |
| MCP servers of one project | the project's MCP file of the engine | the same with `--local`, run inside the project; it is read only once the project is trusted |
| Skills | `~/.numaru/agent/skills/<name>/SKILL.md` | copy the folder; skills already in `~/.agents/skills/` are found without a copy |
| Saved prompts, slash commands | `~/.numaru/agent/prompts/<name>.md` | copy; each file becomes a `/<name>` command |
| Permission rules | `~/.numaru/agent/settings.json`, `permissions.rules`: `{tool, match, action: allow, ask or deny}` | keep numaru's own rules; `nmr setup` puts back any that went missing |
| Default model | `/login`, then `/model` in a session; `nmr models sync` when they run opencodex | |
| Models for helpers and fallback | `~/.numaru/agent/layer-data/numaru/settings.json`: `models.categories`, `models.mainFallback` | edit the JSON, then `nmr models apply` for the fallback and `nmr doctor` to check |
| Features they never want | the same file, `"disabled": [...]` | |
| Facts about the person (language, habits, preferences) | memory, `system/human.md`, global scope | the `memory` tool, never a file edit |
| Facts about one repository | memory, `system/project.md`, project scope | the `memory` tool |

A global MCP server copied into a project's file is a mistake: it is gone as soon as they open another folder.
Keys stay in the environment or the engine's login store (`/login`); never write their value into a file.

Settings that do not fit numaru's schema are not saved; `nmr doctor` names the file and the key of what is
wrong. Hooks of other products have no counterpart; say so instead of inventing one.

## The plan you show

One list, grouped by destination, each line naming the source file, what moves, and the command or edit. Mark
what stays where it is because numaru already reads it. Ask for a yes on the whole or on parts. Afterwards
offer to remember which products they came from and what they kept, moved or refused; write it after a yes.
