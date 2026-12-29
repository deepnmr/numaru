# Memory during the onboarding

Write only what they chose: a number of the list in lane 3, a line they said yes to, or something they told you to
remember. Write it right after the answer, with the `memory` tool. Never edit the memory files directly: the tool
commits each change, and the memory is a git repository, so what was written once stays in its history.

"Only 2 and 4" means that 1 and 3 are not stored anywhere, neither as part of another line nor in the description
of a file. "All" means the whole list. An answer that names no number and no finding is not a yes: ask once, then
let it be.

## How

Give the `scope` of the table each time, and a `reason`; without it the call fails.

- A new file: `op: create` with `file_path`, `description`, `file_text`, `reason`.
- A file that is there (a new memory starts with a `system/human.md`, so "already exists" is normal): `op: read` with the
  path as `name`, then `op: str_replace` with `file_path`, `old_string`, `new_string`, `reason`.

## Where

| What | Scope | File |
|---|---|---|
| The person: language, how they talk, machine and setup that matter later, products they came from and what they kept, working habits, stated preferences, and what they decided here, as far as they chose to have it kept | `global` | `system/human.md` |
| One repository: stack, commands, limits, migration choices made for it | `project` | `system/project.md` (create it with a one-line description when it is missing) |
| Their planning style, as seeds (below) | `global` | `system/human/planning-style.md`, under `## Seed` |

`system/human.md` is a card: lines of the kinds `IDENTITY:`, `ATTRIBUTE:`, `RELATIONSHIP:` and `INSTRUCTION:`, and
what they said about themselves under `## Explicit` as `- [YYYY-MM-DD] <what they said> <!-- src: ... -->`. Follow
the form the file already has. Everything under `system/` is in every prompt, so keep it short; details go to
`reference/` with a `[[path]]` link. What they told you never to do goes word for word to `system/boundaries.md`.

Facts, not a story: "prefers Korean, came from Claude Code, works in one repository at a time in long sessions"
is memory; "went through the onboarding today" is not.

## Seeds about planning

What lane 3 shows about how they plan is a guess from another tool, so it is kept weak and apart. Each seed:

- is a hypothesis ("appears to list the requirements first and leave the rest to the agent"), never a verdict,
- has `confidence: low`, always, however consistent the history looks: another product's habits reflect what
  that product allows, and numaru's own planning sessions will confirm or replace the seed within a few runs,
- names where it comes from: the products, the models mostly seen, the session ids, and today as `seeded:`,
- holds only style, never what a session was about: no code, paths, names of projects or secrets.

A seed stands in the numbered list like any other finding and is written only when they chose it. One line per seed:

```
- [YYYY-MM-DD] (seed) appears to <hypothesis and when it holds> <!-- src: <product>/<session-id>,...; harness: <products>; model: <models>; seeded: YYYY-MM-DD; pattern: inferred-from-external-sessions; confidence: low -->
```

Create the file and the `## Seed` heading with the memory tool when they are missing; add lines, do not
rewrite the ones that are there.
