---
name: dag-library
description: "Keeps a workflow graph in a file and runs it again by its name. Use when the user wants to save a graph, run a saved one, or repeat the same multi-helper job."
---

# Kept graphs

A graph that is needed again is worth a file. This skill is about keeping and repeating it; how to cut the work and write node prompts is in the mass-ulw skill, which you read first when the graph is new.

## Where it lives

One file per graph, `<name>.json`. A name has letters, digits, dots, dashes and underscores. The folders are looked through in this order, and the first file with the name is taken:

1. the folders in the environment variable `NUMARU_DAG_LIBRARY`, separated as in `PATH`
2. `.numaru/dags/` in the project, only when the project's folder is in `trustedWorkspaces`
3. `~/.numaru/dags/`, for all projects of the user

`workflow {action: "library"}` lists what is there and names files that cannot be used, with the reason. The user sees the same with `/dag saved`.

## What it holds

The same definition that `workflow` takes for `start`, with marks that are filled in when it is loaded:

```json
{
  "key": "docs-audit",
  "name": "Docs audit {{date}}",
  "nodes": [
    {"id": "collect", "category": "quick", "prompt": "TASK: List claims in docs/ that src/ contradicts. DELIVERABLE: .numaru/ulw/{{key}}/claims.md. SCOPE: ... STOP WHEN: ..."},
    {"id": "verify", "category": "review", "dependsOn": ["collect"], "prompt": "TASK: Check every claim in .numaru/ulw/{{key}}/claims.md against the source. ... STOP WHEN: ..."}
  ]
}
```

| Mark | Becomes |
|---|---|
| `{{key}}` | the key of this run with its ending; put it into every path a node writes, so that two runs never share a file |
| `{{date}}` | the day in UTC, `20261228` |
| `{{datetime}}` | day and time in UTC, `20261228-093000` |

Marks work in every text of the file. Other double braces stay as they are.

## Running it

- `workflow {action: "load", saved: "docs-audit"}` checks the file and shows the filled-in graph. Nothing starts.
- `workflow {action: "start", saved: "docs-audit"}` starts it. From here on it is a run like any other: `snapshot`, `retry`, `send`, `amend`, `cancel` with its `run_id`.

## The ending of the key

A key with an unchanged graph finds the run that exists instead of starting one. The key in the file is therefore only the beginning, and `suffix` decides how it ends:

| `suffix` | Key | Use it when |
|---|---|---|
| left out | `docs-audit-20261228-093000` | every start shall be a new run; this is the usual case |
| `"20261228"` | `docs-audit-20261228` | one run per day, ticket or release: asking twice finds the same run |
| `""` | `docs-audit` | the earlier result is exactly what is wanted |

A failed node is no reason for a new ending. Repair that run with `retry` or `amend`; a new ending does all the work again.
With an ending of your own, `{{date}}` and `{{datetime}}` stand for the moment the run began, so starting it again later still finds that run. When the file itself was changed since, the start is refused with `definition_conflict`: amend the run, or choose a new ending.

## Keeping a graph

1. Take the definition that ran and proved itself. A graph that has never run is a draft; say so if the user wants to keep it anyway.
2. Replace what belonged to that one run (paths, dates, issue numbers) with marks, or ask the user what should stay fixed.
3. Every prompt must still stand alone: no "as before", no path that exists only on this day.
4. Write the file with the `write` tool: into the project when the team should share it through git, else into the user's folder. Ask which only if it cannot be told from the request.
5. `load` it by its name and read the filled-in result. Then start it once, unless the user does not want that; a run costs model calls.
6. Tell the user the name, the path and how to start it.

Never put keys, passwords or personal data into the file. A changed graph is written over the old file; runs that exist keep the definition they were started with.
