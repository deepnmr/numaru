# 설정 (CONFIG)

이 문서는 코드의 설정 스키마에서 만든다(`node scripts/gen-docs.mjs --write`). 손으로 고치지 않는다.
설정 파일은 `~/.numaru/agent/layer-data/numaru/settings.json` 이다. 스키마에 안 맞는 값은 그 값만 빼고 쓰며 세션을 시작할 때 알린다. 세션이 도는 동안 틀린 값이 새로 생기면 바꾸기 전의 설정을 계속 쓴다. `nmr doctor` 가 틀린 키를 모두 보여 준다.

| 키 | 형식 | 기본값 | 범위 | 뜻 |
|---|---|---|---|---|
| `instructions.rulesBudget` | integer | `8000` | minimum 1000; maximum 40000 |  |
| `guard.redact` | boolean | `true` |  |  |
| `guard.readBeforeEdit` | boolean | `true` |  |  |
| `guard.extraPatterns` | array of string | `[]` | maxItems 64 |  |
| `guard.githubHint` | boolean | `true` |  | After a shell command that runs gh, name the command of the github skill that does the same, once in a session |
| `models.categories` | object (free keys) | `{"default":[],"quick":[],"deep":[],"plan":[],"review":[],"explore":[]}` |  | provider/model, best first. A level behind a colon (provider/model:high) is used by graph nodes and team members; helpers of the task tool think as the engine is set |
| `models.mainFallback` | array of string | `[]` |  | provider/model, best first. A level behind a colon is left out |
| `models.descriptions` | object (free keys) | `{}` |  | What a category is for, by name, as the model that delegates reads it; replaces the built-in text |
| `models.strictModel` | boolean | `false` |  |  |
| `models.exclude` | array of string | `[]` | maxItems 200 | Models that are never used, by model profiles or categories: provider/model or a model of any provider, * for any run of characters, case ignored |
| `models.sync.auto` | boolean | `true` |  |  |
| `models.sync.maxAgeHours` | number | `12` | minimum 0 |  |
| `models.sync.command` | string | `"ocx"` | minLength 1 |  |
| `models.sync.approvedHosts` | array of string | `null` |  |  |
| `profile.active` | string | `"auto"` | maxLength 300 | Model for new sessions without a screen: auto, daily-normal, daily-heavy, geeky-normal, geeky-heavy, an own profile, or provider/model. Empty leaves the model alone |
| `profile.profiles` | object (free keys) | `{}` |  | Own profiles: {name: {title, models: ["provider/model:level", ...]}}; the name of a built-in one replaces it |
| `todo.continue` | boolean | `true` |  |  |
| `todo.maxNudges` | integer | `3` | minimum 1; maximum 20 |  |
| `todo.maxAutoTurns` | integer | `100` | minimum 1; maximum 1000 |  |
| `memory.promptBudget` | integer | `2000` | minimum 200; maximum 20000 | Characters of the list of saved notes in the prompt |
| `memory.recall` | boolean | `true` |  | Name saved notes that match a request |
| `memory.agent` | string | `"auto"` | minLength 1; maxLength 80 | auto gives every project folder its own memory; the same name in several projects shares one |
| `memory.autoIdentity` | string | `"git"` | one of git, path | For agent auto: git gives all linked worktrees of a repository the memory of its main checkout; path gives every folder its own |
| `memory.reflection.enabled` | boolean | `true` |  | Reflect on finished work in the background |
| `memory.reflection.trigger.stepCount` | integer | `25` | minimum 0; maximum 10000 | Answers since the last reflection that start one; 0 never does |
| `memory.reflection.trigger.onCompaction` | boolean | `true` |  | Reflect after the conversation was compacted |
| `memory.reflection.category` | string | `"quick"` | minLength 1; maxLength 64 | Model category for reflections and dreams; without configured models the model of the session is used |
| `memory.reflection.timeoutMinutes` | integer | `15` | minimum 1; maximum 240 | Time limit of one job |
| `memory.reflection.sandbox` | string | `"auto"` | one of auto, required, off | Write protection around the job; required does not run without it |
| `memory.nudge.enabled` | boolean | `true` |  | Remind the agent to save when it has not for a while |
| `memory.nudge.everyUserTurns` | integer | `10` | minimum 1; maximum 1000 | Requests without a saved memory before the reminder |
| `memory.facts.enabled` | boolean | `true` |  | Extract facts from the conversation in the background |
| `memory.facts.debounceSettles` | integer | `4` | minimum 1; maximum 1000 | Finished answers between two extractions |
| `memory.facts.model` | string | `""` | maxLength 200 | provider/model; empty takes the category quick when configured, else the model of the session |
| `memory.dream.enabled` | boolean | `true` |  | Tidy the whole memory now and then |
| `memory.dream.idleMinutes` | integer | `30` | minimum 0; maximum 10000 | Quiet time before a dream; 0 never starts one |
| `memory.dream.minHoursBetween` | integer | `24` | minimum 1; maximum 10000 | Hours between two automatic dreams |
| `memory.dream.shutdownLaunch` | boolean | `true` |  | Dream when a session ends |
| `memory.dream.autoSelectMax` | integer | `5` | minimum 1; maximum 10 | Conversations in one dream |
| `memory.dream.autoSelectMaxChars` | integer | `150000` | minimum 10000; maximum 10000000 | Bytes of conversation in one dream |
| `memory.people.enabled` | boolean | `true` |  | Keep records about people |
| `memory.people.maxEntries` | integer | `40` | minimum 1; maximum 100 | Lines on one card |
| `memory.people.maxEntryChars` | integer | `200` | minimum 50; maximum 500 | Characters of one line |
| `memory.agreements.enabled` | boolean | `true` |  | Count how often standing agreements with the person were broken |
| `memory.agreements.needsHumanThreshold` | integer | `3` | minimum 1; maximum 100 | Breaks after which an agreement needs the person |
| `memory.agreements.maxItems` | integer | `64` | minimum 1; maximum 500 | Agreements kept at most |
| `memory.soul.editNotice` | boolean | `true` |  | Show when persona, identity or boundaries were changed in the background |
| `memory.projection.maxEntriesPerDirectory` | integer | `40` | minimum 0; maximum 10000 | File names per folder in the prompt; 0 shows all |
| `memory.projection.maxBytes` | integer | `24576` | minimum 0; maximum 10000000 | Size of the list of file names in the prompt; 0 sets no limit |
| `memory.compileWarnTokens` | integer | `30000` | minimum 100; maximum 10000000 | Size of system/ that brings a warning; from 80% on a dream is started |
| `memory.runtime.retentionDays` | integer | `7` | minimum 0; maximum 3650 | Idle days after which the record of a conversation that was reflected on goes |
| `memory.runtime.abandonedJournalDays` | integer | `14` | minimum 0; maximum 3650 | Idle days after which the record of a conversation that was not reflected on goes, when that is turned on |
| `memory.runtime.discardUnreflectedJournals` | boolean | `false` |  | Remove records nothing was reflected on yet, and only while reflection works |
| `memory.runtime.completionsDays` | integer | `30` | minimum 0; maximum 3650 | Days the results of reflections and dreams are kept |
| `memory.runtime.passBudgetMs` | integer | `60000` | minimum 1000; maximum 600000 | Time one clean-up of a memory may take; the next one goes on from there |
| `memory.runtime.maxBytes` | integer | `2147483648` | minimum 0; maximum 1099511627776 | Size of runtime/ in bytes; /doctor warns from 80% on; 0 sets no limit |
| `memory.projects` | object (free keys) | `null` |  | Other values for single projects, by the absolute path of the folder |
| `skills.disabled` | array of string | `[]` | maxItems 64 | Built-in skills to leave out, by name. Skills of your own are not affected |
| `skills.enabled` | array of string | `null` | maxItems 256 | When set, only these skills are listed, wherever they come from; disabled still leaves a built-in one out |
| `skills.commitFooter` | string | `"Made with [numaru](https://www.npmjs.com/package/numaru)"` | maxLength 300 | Last line of commits made with the git skill. Empty adds none |
| `delegate.maxConcurrent` | integer | `4` | minimum 1; maximum 32 |  |
| `delegate.perProvider` | object (free keys) | `{}` |  |  |
| `delegate.maxQueued` | integer | `64` | minimum 1; maximum 10000 |  |
| `delegate.timeoutMinutes` | number | `30` | minimum 0; maximum 10080 |  |
| `delegate.categoryInstructions` | object (free keys) | `{}` |  |  |
| `delegate.agentInstructions` | object (free keys) | `{}` |  | Text added to the instructions of an agent, by agent name; file://<path> reads it from a file in the project or in the agents folder (~ is the home folder, a relative path starts at the project) |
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
| `claims.nudge` | boolean | `false` |  | Tell the model of claims in its answer that no check of the session supports, and hand them to reviewers; off, verdicts are only written into the session |
| `aside.contextChars` | integer | `20000` | minimum 1; maximum 200000 |  |
| `aside.timeoutMs` | integer | `120000` | minimum 1; maximum 600000 |  |
| `format.mode` | string | `"best-effort"` | one of off, best-effort, required | Format a file after an edit with the formatter the project has set up; required reports a missing one as an error |
| `format.languages` | object (free keys) | `{}` |  | false leaves a language out: typescript, python, or the ending of the file |
| `format.maxFileBytes` | integer | `1048576` | minimum 1; maximum 104857600 | Larger files are left alone |
| `format.timeoutMs` | integer | `3000` | minimum 1; maximum 30000 | Time limit of one run |
| `format.bun` | boolean | `false` |  | In a Bun project with prettier settings, format with bun fmt instead when this bun has a formatter and no script of the project takes its name |
| `comments.prompt` | string | `""` | maxLength 8000 | Own text instead of the built-in advice; {{comments}} stands for the comments that were found |
| `codetools.servers` | object (free keys) | `{"typescript":{"command":"typescript-language-server","args":["--stdio"],"extensions":[".ts",".tsx",".js",".jsx",".mjs",".cjs",".mts",".cts"]},"python":{"command":"pyright-langserver","args":["--stdio"],"extensions":[".py",".pyi"]},"go":{"command":"gopls","args":[],"extensions":[".go"]},"rust":{"command":"rust-analyzer","args":[],"extensions":[".rs"]}}` |  |  |
| `codetools.timeoutMs` | integer | `10000` | minimum 1; maximum 120000 |  |
| `codetools.diagnosticsWaitMs` | integer | `3000` | minimum 1; maximum 30000 |  |
| `codetools.maxChars` | integer | `4000` | minimum 100; maximum 100000 |  |
| `codetools.afterEdit` | boolean | `true` |  | Ask the language server after an edit in a trusted folder and add the errors to the result |
| `web.timeoutSeconds` | number | `15` | minimum 0.01; maximum 120 |  |
| `web.maxBytes` | integer | `1048576` | minimum 1; maximum 10485760 |  |
| `web.search.endpoint` | string | `"https://html.duckduckgo.com/html/"` | minLength 1; maxLength 4096 |  |
| `web.search.format` | string | `"ddg-html"` | one of ddg-html, searxng-json |  |
| `xsearch.model` | string | `"grok-4.20-0309-non-reasoning"` | minLength 1; maxLength 200 | Model of xAI that carries out x_search. The tool exists only while xAI is connected |
| `browser.engine` | string | `"auto"` | one of auto, ego, playwright |  |
| `browser.executablePath` | string | `""` | maxLength 4096 |  |
| `browser.confirmPatterns` | array of string | `[]` | maxItems 100 |  |
| `image.model` | string | `""` | maxLength 200 |  |
| `image.maxCount` | integer | `4` | minimum 1; maximum 4 |  |
| `image.sizes` | array of string | `["256x256","512x512","1024x1024"]` | minItems 1; maxItems 8 |  |
| `image.timeoutSeconds` | number | `120` | minimum 0.01; maximum 600 |  |
| `screen.enabled` | boolean | `false` |  |  |
| `screen.intervention` | string | `"continue"` | one of continue, pause | What a background action does while you use the same app: continue, or pause until you leave it |
| `background.maxRunning` | integer | `8` | minimum 1; maximum 128 |  |
| `background.orphans` | string | `"ask"` | one of ask, kill, keep |  |
| `goal.maxIdleTurns` | integer | `3` | minimum 1; maximum 20 |  |
| `goal.maxAutoTurns` | integer | `100` | minimum 1; maximum 1000 |  |
| `ulw.keywords` | boolean | `true` |  | Turn ultrawork on when a message asks for it with the word ulw or ultrawork |
| `ulw.continue` | boolean | `true` |  | Carry on an unfinished ulw-loop run or ulw-execute plan |
| `ulw.todoReminder` | boolean | `true` |  | Ask an ultrawork session to weigh helpers when its first todo list starts |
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
| `thread.wake` | boolean | `true` |  | A message to a closed session without a terminal starts it again |
| `panel.enabled` | boolean | `false` |  | Show the panel above the editor; --side-panel does it for one run |
| `panel.width` | string | `"26%"` |  | Width of one column of the panel, in percent of the screen (10% to 50%) or in characters; held between 32 and 80 |
| `panel.minColumns` | integer | `120` | minimum 60; maximum 400 | A narrower screen gets one column over its whole width |
| `panel.usagePollSeconds` | integer | `150` | minimum 60; maximum 3600 | Time between two looks at the subscription, for all sessions together |
| `panel.sections.session` | boolean | `true` |  |  |
| `panel.sections.goal` | boolean | `true` |  |  |
| `panel.sections.context` | boolean | `true` |  |  |
| `panel.sections.usage` | boolean | `false` |  | Reads the stored login of Claude or ChatGPT and asks the vendor how much of the subscription is used |
| `panel.sections.agents` | boolean | `true` |  |  |
| `panel.sections.tools` | boolean | `true` |  |  |
| `panel.sections.files` | boolean | `true` |  |  |
| `panel.sections.memory` | boolean | `true` |  |  |
| `evidence.retentionDays` | integer | `30` | minimum 0; maximum 3650 | Days without a change after which screenshots, pictures, handoffs and the folders of finished work in .numaru/ are removed; 0 keeps them |
| `upper.wakeSources` | array of string | `["message"]` | maxItems 32 |  |
| `upper.sessionRoots` | array of string | `[]` | maxItems 64 |  |
| `admin.updateCheck` | boolean | `true` |  |  |
| `admin.registry` | string | `"https://registry.npmjs.org"` | minLength 1; maxLength 2048 |  |
| `disabled` | array of string | `[]` | maxItems 64 |  |
| `trustedWorkspaces` | array of string | `[]` | maxItems 1024 | 작업 폴더의 실제 절대 경로와 정확히 일치하는 항목만 인정합니다. 심볼릭 링크 경로는 권한을 주지 않습니다. |

