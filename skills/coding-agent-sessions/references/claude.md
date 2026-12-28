# Claude Code and Claude Desktop

Looked up in `~/.claude`, in `%APPDATA%\Claude` on Windows, and in every `--root`:

- `projects/<encoded folder>/<session-id>.jsonl`: the sessions of Claude Code; the file name is the id.
- `transcripts/*.jsonl`: short exports with `type`, `timestamp`, `content` and tool fields; often the name is
  the only id there is.
- `pre-compact-session-histories/*.jsonl`: what a session held before it was compacted, with `sessionId`,
  `cwd`, `message`, `uuid` and `parentUuid`.

Project lines usually repeat `sessionId`, `cwd`, `version`, `gitBranch` and `message.model`. When you rebuild
what happened, keep the order of the lines and keep apart the kinds of entries: answer text, thinking, tool
calls, tool results and progress.

## Helpers

A session may own a folder of the same name beside its file:

```
projects/<encoded folder>/<session-id>/
  subagents/agent-<agentId>.jsonl            helper started with the Task tool
  subagents/agent-<agentId>.meta.json        agentType, description, toolUseId
  subagents/workflows/wf_<id>/agent-*.jsonl  helpers of a workflow, with .meta.json files
  subagents/workflows/wf_<id>/journal.jsonl  the workflow's own log: not a session
  workflows/wf_<id>.json                     the workflow run
  tool-results/*.txt                         tool output too large for the transcript
```

The lines of a helper carry `isSidechain: true`, `agentId`, `promptId` and a `sessionId` that is the
**parent's**. So the identity of a helper is its `agentId` (also in the file name), and its parent is the
folder name above `subagents/`. Its first user line is the task it was given; the `.meta.json` adds the
readable description and the agent type.

The finder reports a helper as `platform: claude`, `id: <agentId>`, `parent_id: <session-id>`,
`agent: <agentType>`, with description and task as its first prompt. Older versions of Claude Code wrote
helpers into the main file as lines with `isSidechain: true`; those stay inside the main session.
