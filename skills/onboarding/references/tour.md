# What numaru adds: the catalog of the tour

Written into the skill on purpose: the person's computer has the installed layer but often no checkout to
explore. Before you give a number from here, it is fine to confirm it with the `give-me-tips` skill, which reads
the installed source. Offer three to five points at a time and go deeper where they ask.

- **Helpers with roles.** Four roles are built in: `explore` finds code, `plan` turns evidence into a plan and
  `review` judges it, all three only reading; `worker` changes code and checks it. Each runs on the models of a category (`default`, `quick`, `deep`, `plan`,
  `review`, `explore`), so cheap reading and hard thinking go to different models. `task` hands out pieces of
  work, side by side or in the background, also in a git worktree of their own.
- **Teams and graphs.** `team_create`: up to eight named helpers that write to each other and share a task list.
  `workflow`: steps in waves, a step starts when the ones it needs are done; a failed step is run again alone,
  and a graph you need again is kept by name. Both go on after a restart. `/dag` shows the runs.
- **One word to remember: `ulw`.** Do not learn the workflows up front, they come with use. Put `ulw` (or
  `ultrawork`) anywhere in a message and the agent plans, delegates, proves and reports, and keeps going on
  unfinished work until it is proven. `/ulw-plan`, `/ulw-loop`, `/ulw-execute`, `/ulw-research` and `/mass-ulw`
  are the named workflows. Whenever a line or a feature makes them curious, they can ask, and the
  `give-me-tips` skill explains it from the code.
- **mass-ulw.** Big jobs as a graph of helpers in waves, some waiting for others, so they finish sooner.
  "mass ulw research", "mass ulw loop" or "mass ulw plan" loads mass-ulw together with that workflow.
- **Goals and plans that survive.** `goal_set` holds one objective, and the session carries on by itself until it
  is met or blocked; `/goal` pauses or clears it. `/plan`, `/work` and `/verify` write a plan file, load it as a to-do list
  and judge the evidence per criterion. ulw-loop keeps goals and proof in `.numaru/ulw-loop/`.
- **When a model fails.** The main session switches to `models.mainFallback` and says so in a warning that also
  stays in the record; helpers go down the models of their category, and every answer tells which model
  really answered. Errors another model cannot fix do not burn through the list.
- **Memory.** A git repository per project and one for all projects, below `~/.numaru/memory`. The agent reads
  it at every start and writes with the `memory` tool. In the background small jobs pick out facts, reflect after
  long work, and tidy everything now and then. **Kibitzer**, a read-only advisor beside each session, brings
  up a stored note as `recalled memory: ...` when it would change the next step, and otherwise stays silent.
- **Skills.** Procedures read only when a task fits: `init-deep`, `frontend`, `visual-qa`, `hyperplan`, `refactor`,
  `review-work`, `eval-integrity`, `remove-ai-slops`, `git`, `github`, `code-review`, `debugging`, `plan-work`, `verify-work`,
  `large-research`, `handoff`, `dag-library`, the ULW family, `coding-agent-sessions` (their earlier sessions
  of any agent) and `give-me-tips`. Their own skills go to `~/.numaru/agent/skills/` or `~/.agents/skills/`.
- **Checks after every edit.** A file must be read before it is changed, the project's own formatter runs after an
  edit, new comments are shown to the agent once more, and `code_diagnostics` asks the language server.
  `code_definition`, `code_references`, `code_symbols`, `code_rename` and `code_rewrite` (structural, previewed
  before the edit) come with it.
- **Safety by default.** Permission rules ask before risky commands, secrets are masked in what tools return,
  private files are closed, and a project is only trusted when they say so. `nmr --yolo` turns the questions off
  for one run, and still keeps the deny rules.
- **MCP servers.** The engine reads the servers of `~/.numaru/agent/mcp.json` for every project and those of a
  trusted project of its own; `nmr mcp add`, `nmr mcp list` and `/mcp` manage them. numaru brings none of its
  own, so nothing is connected that they did not choose.
- **Web, browser, pictures.** `web_search` and `web_fetch`, a browser with its own empty profile that asks before
  irreversible clicks, `html_render`, image generation and editing, and `x_search` when xAI is connected.
- **Work that finishes later.** `bg_run` for long commands, `monitor` to be woken by a line of output or a file.
- **Sessions that talk.** The agent can list their open sessions, read and write to them, open one without a
  terminal, and bind one to a chat (`thread_...` tools, `nmr thread` from a shell). `/aside` asks a side question
  without touching the conversation.
- **The panel.** `nmr --side-panel`: model, cost, goal, context, helpers, tool calls, changed files and memory
  above the input.
- **Questions with choices.** The `ask` tool shows real options and free text instead of burying a decision in
  prose; without a screen it returns at once instead of hanging.
- **AGENTS.md.** `/init-deep` writes one for the project and one for each folder that deserves it; larger
  projects are read by helpers of a graph. Later the advisor says in one line, at most once a week per project,
  when the files are missing or behind; `/init-deep-advisor off` ends that. On this first conversation lane 6
  carries the offer.
- **Nothing is reported home.** numaru sends no usage statistics. By itself it only asks the npm registry once a
  day whether a new version exists (`admin.updateCheck`); the engine refreshes its model list. Everything else
  goes only to the model provider they connect.
- **Turning things off.** Every feature has a name, and `{"disabled": [...]}` in
  `~/.numaru/agent/layer-data/numaru/settings.json` leaves it out. `nmr doctor` checks the installation.
- **This tour again.** It does not start by itself. They can ask for the numaru tour at any time.
