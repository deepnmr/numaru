# 설정 (CONFIG)

이 문서는 코드의 설정 스키마에서 만든다(`node scripts/gen-docs.mjs --write`). 손으로 고치지 않는다.
설정 파일은 `~/.numaru/agent/layer-data/numaru/settings.json` 이다. 스키마에 안 맞는 값은 저장되지 않는다.

| 키 | 형식 | 기본값 | 범위 | 뜻 |
|---|---|---|---|---|
| `instructions.rulesBudget` | integer | `8000` | minimum 1000; maximum 40000 |  |
| `guard.redact` | boolean | `true` |  |  |
| `guard.readBeforeEdit` | boolean | `true` |  |  |
| `guard.extraPatterns` | array of string | `[]` | maxItems 64 |  |
| `models.categories` | object (free keys) | `{"default":[],"quick":[],"deep":[],"plan":[],"review":[],"explore":[]}` |  |  |
| `models.mainFallback` | array of string | `[]` |  |  |
| `models.strictModel` | boolean | `false` |  |  |
| `models.sync.auto` | boolean | `true` |  |  |
| `models.sync.maxAgeHours` | number | `12` | minimum 0 |  |
| `models.sync.command` | string | `"ocx"` | minLength 1 |  |
| `models.sync.approvedHosts` | array of string | `null` |  |  |
| `todo.continue` | boolean | `true` |  |  |
| `todo.maxNudges` | integer | `3` | minimum 1; maximum 20 |  |
| `todo.maxAutoTurns` | integer | `100` | minimum 1; maximum 1000 |  |
| `memory.promptBudget` | integer | `2000` | minimum 200; maximum 20000 |  |
| `memory.recall` | boolean | `true` |  |  |
| `delegate.maxConcurrent` | integer | `4` | minimum 1; maximum 32 |  |
| `delegate.perProvider` | object (free keys) | `{}` |  |  |
| `delegate.maxQueued` | integer | `64` | minimum 1; maximum 10000 |  |
| `delegate.timeoutMinutes` | number | `30` | minimum 0; maximum 10080 |  |
| `delegate.categoryInstructions` | object (free keys) | `{}` |  |  |
| `workers.perModel` | integer | `5` | minimum 0; maximum 1000 | Workers (graph nodes and team members) that may be at work on one model at once; 0 sets no limit |
| `workers.total` | integer | `0` | minimum 0; maximum 1000 | Workers at work at once in this session; 0 stands for twice the processor count, at least 8 |
| `team.maxMembers` | integer | `8` | minimum 1; maximum 8 | Most members of one team |
| `team.maxParallel` | integer | `4` | minimum 1; maximum 8 | Members started at the same time while a team is created |
| `team.maxMinutes` | integer | `120` | minimum 1; maximum 10080 | Time limit for creating a team |
| `team.teams` | object (free keys) | `{}` |  | Named teams: {name: {members: [{name, category or subagent_type, prompt}]}} |
| `graph.maxNodes` | integer | `64` | minimum 1; maximum 10000 | Nodes in one run |
| `graph.maxRuns` | integer | `16` | minimum 1; maximum 1000 | Unfinished runs of one session |
| `graph.maxPromptBytes` | integer | `262144` | minimum 1; maximum 10485760 | Size of one node's prompt |
| `graph.retentionDays` | integer | `7` | minimum 1; maximum 3650 | Days a finished run is kept |
| `graph.heartbeatMs` | integer | `15000` | minimum 1000; maximum 3600000 | Time between two signs of life for programs that watch runs |
| `graph.historyLimit` | integer | `256` | minimum 1; maximum 100000 | Events in one answer of graph.history |
| `graph.historyMax` | integer | `1000` | minimum 1; maximum 100000 | Most events a program may ask for at once |
| `aside.contextChars` | integer | `20000` | minimum 1; maximum 200000 |  |
| `aside.timeoutMs` | integer | `120000` | minimum 1; maximum 600000 |  |
| `codetools.servers` | object (free keys) | `{"typescript":{"command":"typescript-language-server","args":["--stdio"],"extensions":[".ts",".tsx",".js",".jsx",".mts",".cts"]},"python":{"command":"pyright-langserver","args":["--stdio"],"extensions":[".py"]},"go":{"command":"gopls","args":[],"extensions":[".go"]},"rust":{"command":"rust-analyzer","args":[],"extensions":[".rs"]}}` |  |  |
| `codetools.timeoutMs` | integer | `10000` | minimum 1; maximum 120000 |  |
| `codetools.diagnosticsWaitMs` | integer | `2000` | minimum 1; maximum 30000 |  |
| `codetools.maxChars` | integer | `4000` | minimum 100; maximum 100000 |  |
| `web.timeoutSeconds` | number | `15` | minimum 0.01; maximum 120 |  |
| `web.maxBytes` | integer | `1048576` | minimum 1; maximum 10485760 |  |
| `web.search.endpoint` | string | `"https://html.duckduckgo.com/html/"` | minLength 1; maxLength 4096 |  |
| `web.search.format` | string | `"ddg-html"` | one of ddg-html, searxng-json |  |
| `browser.engine` | string | `"auto"` | one of auto, ego, playwright |  |
| `browser.executablePath` | string | `""` | maxLength 4096 |  |
| `browser.confirmPatterns` | array of string | `[]` | maxItems 100 |  |
| `image.model` | string | `""` | maxLength 200 |  |
| `image.maxCount` | integer | `4` | minimum 1; maximum 4 |  |
| `image.sizes` | array of string | `["256x256","512x512","1024x1024"]` | minItems 1; maxItems 8 |  |
| `image.timeoutSeconds` | number | `120` | minimum 0.01; maximum 600 |  |
| `screen.enabled` | boolean | `false` |  |  |
| `background.maxRunning` | integer | `8` | minimum 1; maximum 128 |  |
| `background.orphans` | string | `"ask"` | one of ask, kill, keep |  |
| `goal.maxIdleTurns` | integer | `3` | minimum 1; maximum 20 |  |
| `goal.maxAutoTurns` | integer | `100` | minimum 1; maximum 1000 |  |
| `ulw.keywords` | boolean | `true` |  | Turn ultrawork on when a message asks for it with the word ulw or ultrawork |
| `ulw.continue` | boolean | `true` |  | Carry on an unfinished ulw-loop run or ulw-execute plan |
| `kibitzer.enabled` | boolean | `true` |  | Watch the session and bring up stored notes that matter |
| `kibitzer.maxItems` | integer | `2` | minimum 1; maximum 5 | Most notes one wake may bring up |
| `kibitzer.category` | string | `"quick"` | minLength 1; maxLength 64 | Model category; without configured models the model of the session is used |
| `kibitzer.eventCaps.toolArgs` | integer | `400` | minimum 0; maximum 20000 |  |
| `kibitzer.eventCaps.resultHead` | integer | `600` | minimum 0; maximum 20000 |  |
| `kibitzer.eventCaps.assistant` | integer | `1500` | minimum 0; maximum 20000 |  |
| `kibitzer.eventCaps.prompt` | integer | `4000` | minimum 0; maximum 20000 |  |
| `kibitzer.sidecarMaxTokens` | integer | `48000` | minimum 8000; maximum 1000000 | Context budget; at 60% a fresh resident takes over |
| `kibitzer.maxConcurrentWakes` | integer | `2` | minimum 1; maximum 16 | Wakes at once on this computer |
| `kibitzer.toolBudget` | integer | `8` | minimum 1; maximum 64 | Read-only tool calls in one wake |
| `kibitzer.queryExpansion` | boolean | `false` |  | Let it add related words to its own note searches |
| `kibitzer.projects` | object (free keys) | `null` |  | Other values for single projects, by the absolute path of the folder |
| `upper.wakeSources` | array of string | `["message"]` | maxItems 32 |  |
| `upper.sessionRoots` | array of string | `[]` | maxItems 64 |  |
| `admin.updateCheck` | boolean | `true` |  |  |
| `admin.registry` | string | `"https://registry.npmjs.org"` | minLength 1; maxLength 2048 |  |
| `disabled` | array of string | `[]` | maxItems 64 |  |
| `trustedWorkspaces` | array of string | `[]` | maxItems 1024 | 작업 폴더의 실제 절대 경로와 정확히 일치하는 항목만 인정합니다. 심볼릭 링크 경로는 권한을 주지 않습니다. |

