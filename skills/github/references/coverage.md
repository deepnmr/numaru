# GitHub command coverage — 83fe708f

The local `scripts/surface.mjs` registry has **223 CLI commands** in 35 groups. Of these, **221** correspond by name or purpose to operations in `shared-skills/skills/github/scripts/surface.ts` at the pinned revision. The two extras, `run annotations` and `milestone view`, are excluded from the table. Nested repository operations count separately; `status view` counts once.

These are registry counts, not proof of equivalent behavior, arguments, scopes, output or live GitHub support. For example, `run start` maps to dispatch, `pr queue` enqueues and `pr queue-view` reads the queue. `pr checkout`, `repo clone` and `gist clone` return plans, not local checkouts.

| Group | CLI counterparts / pinned | Missing named operations |
|---|---:|---|
| pr | 33/33 | — |
| issue | 21/21 | — |
| run | 13/14 | approve |
| commit | 4/4 | — |
| check | 1/1 | — |
| workflow | 2/4 | enable, disable |
| cache | 2/2 | — |
| branch | 4/4 | — |
| tag | 4/4 | — |
| comment | 2/2 | — |
| repo | 33/37 | deployKey.add, deployKey.delete, addCollaborator, removeCollaborator |
| ruleset | 3/6 | create, edit, delete |
| branch-protection | 1/3 | set, delete |
| release | 10/10 | — |
| label | 6/6 | — |
| secret | 3/3 | — |
| variable | 4/4 | — |
| gist | 7/7 | — |
| project | 19/19 | — |
| discussion | 9/9 | — |
| milestone | 4/4 | — |
| codespace | 5/6 | create |
| attestation | 1/1 | — |
| ssh-key | 1/3 | add, delete |
| gpg-key | 1/3 | add, delete |
| search | 5/5 | — |
| status | 1/1 | — |
| org | 4/4 | — |
| auth | 1/1 | — |
| api | 3/3 | — |
| notification | 4/4 | — |
| alert | 3/4 | update |
| deployment | 4/5 | review |
| webhook | 2/6 | create, edit, delete, ping |
| user | 1/1 | — |
| **Total** | **221/244** | **23 missing** |

## Interface exclusions

- The JavaScript SDK exposes **212 methods** with writes enabled and **115** by default (read-only). `surface.ops` describes the larger set with runtime schemas and write metadata. SDK names use camel case; nested repository verbs are flattened.
- **11 commands are CLI-only:** `pr attach`, `repo create`, `repo edit`, `repo delete`, `secret set`, `secret delete`, `variable set`, `variable delete`, `run download`, `release download` and `release upload`. The downloads save one artifact ZIP or release asset by ID, not a whole run or release. SDK and MCP also omit log file output and CLI file indirection.
- MCP advertises **113 tools** over stdio: the default SDK set minus `api rest` and `api graphql`. It retains `api rate`. No write tools or HTTP server.

## Other limits

- Raw REST is GET-only with some sensitive routes restricted; GraphQL is query-only. Do not use raw requests to bypass exclusions. Secret operations use repository or environment scope and sealed file/stdin input. `variable get` returns metadata, not the value. Attestations are listed, not verified.
- Projects use owner login or `@me` and a project number. Copies stay with the owner; links are to repositories, not teams. No visibility edits, draft text edits, field-name lookup for item edits, closed-only or item query filters. Numeric field edits take nonnegative integers. Field values on items are a partial selection, up to 30 per item.
- Check CLI help or the SDK schema for supported arguments. Fixture tests cover representative operations and policy, not every endpoint or GitHub schema version.
