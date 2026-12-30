# numaru

numaru is a work layer for a terminal coding agent. It runs on the mitdol engine, and you start it with `nmr`.
It adds sub-agents, model routing, to-do lists and goals, notes that survive sessions, messages between sessions, code tools, a check
of every edit, a panel with the state of the work, web and browser tools, and default permission rules.

This is an early release (2026.12.30-4: year.month.day, then the count of releases that day). Read [known limits](docs/KNOWN-LIMITS.md) before you use it on work that matters:
one serious and seventeen medium security findings are still open. 한국어 안내는 [README.ko.md](README.ko.md)에 있습니다.

## What you need

- macOS on Apple Silicon. Other systems: see [platforms](docs/KNOWN-LIMITS.md#platforms).
- Node.js 22.19 or newer.
- An account or an API key of a model provider, or a local model server. numaru does not include a model.

## Install

```sh
npx numaru@latest
export PATH="$HOME/.numaru/bin:$PATH"
```

The first command installs numaru and its engine below `~/.numaru`. It does not edit your shell profile;
add the second line to it yourself if you want `nmr` in every terminal.

## Start

```sh
cd your-project
nmr
```

1. The first time in a folder, `nmr` asks whether you trust it. Trust only projects whose settings and extensions may run.
2. Connect a model: type `/login`, or set the API key variable of your provider before you start `nmr`.
   If you run opencodex on this computer, `nmr models sync` imports its model list instead.
3. Choose a model: type `/model`.
4. Ask for work. `/plan`, `/work` and `/verify` split bigger jobs into steps.

Without a connected model `nmr` opens, but it cannot answer. The line "Model export command is unavailable" only
means that opencodex is not installed; you can ignore it.

```sh nmr-doc-test
"$NMR" --version
"$NMR" doctor
```

`nmr doctor` checks the installation. WARN means something optional is missing.

## ULW and YOLO

Write `ulw` or `ultrawork` anywhere in a message and numaru works by the ultrawork rules: plan, delegate, prove, report.
Quoted text, code, file names, reports of other sessions, and "do not use ulw", "no ulw" or "without ulw" do not count. The workflows are also commands, each followed by a
request: `/ulw`, `/ultrawork`, `/ulw-plan`, `/ulw-execute`, `/ulw-loop`, `/ulw-research` and `/mass-ulw`.
A message that begins with "run mass ulw" or "use ulw-research" (also `start`, `do`, `execute`) counts like the command.
Anywhere else in a sentence, and in every question, the agent judges whether you meant it.

- **ulw-loop** keeps goals, success criteria and proof in `.numaru/ulw-loop/`. A goal closes only with recorded proof, the
  last one only with a complete review form. In a git repository it also names proof that is older than the last change of your files.
- **ulw-research** keeps a copy of every source and holds the report against them: a program compares numbers, dates and
  quotations, a second helper reads each sentence, and the file goes out when both are done.
- **ulw-execute** follows the checkboxes of a plan file. A plan with rows that could not be done (`[~]`) ends as delivered
  in part, with those rows named. Write `/ulw-execute <plan> --light` for plain work: one check at the end instead of one for every row.
- Both **go on by themselves** after a finished turn, at most eight times in a row and only while something changes. Press
  Escape to stop. An answer that the model refused is never repeated by itself. Turn it off with `{"ulw":{"continue":false}}`, and the keyword with `{"ulw":{"keywords":false}}`.

Work can be resumed after a restart; outside actions are not guaranteed to happen exactly once.

## Teams and graphs

The agent can hand out work in three ways. You only say what you want, for example "do this as a team"
or "`mass-ulw` ..."; the agent calls the tools.

- **Teams** (`team_create`): up to eight named helpers that write to the agent and to each other while they work, and share a
  list of tasks. Save a team you use often in `.numaru/teams/<name>/config.json` of a trusted project, or in the settings.
- **Graphs** (`workflow`): steps with an order. A step starts when the steps it needs are done. When one fails, only that
  step is run again; a corrected graph runs only what changed. You can stop a run, leave guidance for its steps and resume it. A small request gets a small graph; say "thoroughly" or "all of them" for a wide one. `/dag` lists the runs, `/dag <id>` shows one.
- **Research** (`task` with the `explore` helper): reads the project and, with the web tools, documentation and public
  sources. It changes nothing and names its sources.

- **Kept graphs**: a graph you need again gets a name ("keep this graph as nightly") and lies as a file in `~/.numaru/dags`, or in
  `.numaru/dags` of a project in `trustedWorkspaces`. "Run nightly" starts it again; `/dag saved` lists them.

Every helper is an `nmr` process of its own with the tools and permission rules of your session; its questions appear in your
session. Helpers cannot start helpers. When you leave, they stop; when you open the session again, unfinished graphs and
teams go on, and helpers that were cut off continue their conversation. Finished runs are kept for seven days.

Each helper makes its own model calls, so a large graph can become expensive. At most five work on one model at once
(`workers.perModel`). The limits are in the [settings](docs/CONFIG.md) under `workers`, `team` and `graph`. To turn these
tools off, add `"team"` or `"graph"` to `disabled`.

Start with `nmr --yolo` to run **every shell command without a question**, also `rm -rf`, `sudo` and `git push --force`,
in the conversation, in background commands, in sub-agents and in helpers, with or without a screen. Plan execution, task
merges, process input and monitor restoration skip their confirmation too. Nothing asks you before files are lost, so use it
only where that is acceptable; it is not a sandbox. What still holds: `deny` rules, private-file protection, project trust,
masking, and the questions of other tools such as file writes to protected settings. The mode is off by default, shows a
warning, and ends with the process. With a request on the command line write `nmr --yolo -- "your request"`.

## Working skills

Procedures the agent follows when a request fits, or when you type the command. Text after the command is your request.

| Command | What it does |
|---|---|
| `/frontend` | designs, builds and polishes web pages: a `DESIGN.md` first, style guides, 95 whole designs (brands such as GitHub, Slack or Stripe) and 57 sheets for named directions such as neobrutalism, a guide to texts, measured with Lighthouse and looked at with `/visual-qa`. It decides what a screen is for before the code, and a guard finds in the source what gives generated pages away: colored side lines, advertising, emoji as symbols, empty badges |
| `/programming <request>` | strict practice for Python, Rust, TypeScript, JavaScript and Go: reads the rules of the language first, checks the result with its own checkers and a review loop; finds tests that guard nothing and can show whether a test notices a mistake |
| `/data-scientist <question>` | answers questions about CSV, Parquet and JSON files with DuckDB and Polars in a Python session that stays alive, and draws charts it has looked at |
| `/coding-agent-sessions` | finds and reads sessions of 29 coding agents on this computer (numaru, Claude Code, Codex, OpenCode, Antigravity CLI and others), a piece of a long one at a time if wanted. It only reads; what it reads goes into the conversation and to the model provider |
| `/give-me-tips` | explains a line or a feature that numaru showed, from the installed sources |
| `/onboarding` | a first conversation for new users: a tour, bringing settings over from other agents, past sessions, an estimate of savings, memory, `AGENTS.md`. What it finds out about you is shown as a numbered list, and only what you pick is remembered. It never starts by itself |
| `/ast-grep` | finds and rewrites code by its syntax tree: checks a pattern first, previews every rewrite, writes in a second run |
| `/lsp-setup` | finds the languages of a project, installs their language servers (in the project where possible), names the settings entry for the code tools and proves that the server answers |
| `/browser <request>` | works in your signed-in ego lite, or in a browser of its own for scraping, network capture and traces |
| `/ultimate-browsing <request>` | gets pages that block programs: a fetch chain with browser fingerprints, dated archive copies and readers for platforms |
| `/visualize <request>` | builds one offline HTML chart or table, checked light and dark at two widths, with bars held against their numbers |
| `/hyperplan <request>` | five helpers with opposed positions dispute a plan in three rounds, a separate planner writes down what holds. More than fifteen model turns |
| `/threads <request>` | works with several of your other sessions at once: one message to each, a wait for every answer, one line per session. Without a request it is a menu to write to, stop, close or archive one |
| `/init-deep` | writes `AGENTS.md` files: one for the project, one for each folder that deserves it. Large projects are read by helpers in portions |
| `/refactor <target>` | restructures code in small steps, each checked by tests |
| `/remove-ai-slops` | takes needless comments, guards, layers and dead code out of recent changes, after tests hold the behaviour; a needless test goes only with a proof |
| `/review-work` | tries finished work for real, then lets one separate reviewer judge it |
| `/eval-integrity` | judges whether an evaluation, benchmark, A/B test or LLM judge can carry the claim made from it: PASS, FAIL or INCONCLUSIVE, with the evidence and the smallest repair. It only reads |
| `/visual-qa` | takes pictures of pages (phone and desktop, light and dark) or of a terminal program, and has two reviewers go through a checklist. It can hold, refuse or drop a request and press a button twice, to see whether the page tells the truth then, and it measures what pictures hide: contrast behind the letters in both themes, the order of headings, the width from phone to desktop, and whether controls keep their size in every state |
| `/git` | commits in units that belong together, push, worktrees, rebase, search in the history. It was called `/git-master`; the old name still works |
| `/github` | pull requests, checks and their failed logs, waiting for CI, reviews, merging the commit that was verified, issues, workflow runs |

The other built-in skills are commands as well: `/plan-work`, `/verify-work`, `/debugging`, `/large-research`, `/code-review`, `/dag-library`.
Leave skills out with `{"skills":{"disabled":["hyperplan"]}}`.

- **`/bug`** writes a problem report to a file on this computer after showing it to you. Nothing is sent.
- **Settings by request.** Ask for a change, for example "no more than three helpers at once": the agent proposes it, you confirm it on the screen,
  and `/settings-revert` takes it back. Only listed settings can be changed this way, never permissions, trust, programs or where data goes.
- **`/agreements`** keeps what you agreed with the agent and tells when it was
  broken three times.
- **`models.exclude`** names models that numaru never picks, by name or pattern.
- **Commits made with the git skill end with the line "Made with numaru" and a link.** Change it with `{"skills":{"commitFooter":"..."}}`; an
  empty text adds none. Author and committer are always you.
- `/github` needs a login: `gh auth login` once, or `GH_TOKEN` or `GITHUB_TOKEN` before you start `nmr`. The token goes only to `api.github.com`. It does not know
  GitHub Enterprise Server. Reading needs no request of yours; comments, reviews and merges do. The rule is in the skill's text; no program enforces it.
- In a project whose larger source folders have no `AGENTS.md`, or where it has fallen behind, a session in a terminal says so in
  one line, at most once in seven days. `/init-deep-advisor off` ends that for the project, `off everywhere` for all.
- Writing the `AGENTS.md` at the top asks you each time, because later sessions obey it.
- `/frontend` reads from public catalogs on the web when a task needs them. To measure speed it needs Lighthouse: the project's own, or about 100 MB
  in `~/.numaru/lighthouse` that it loads only when asked with `--install`. Its search needs `python3`. The brand designs are descriptions by
  other authors ([NOTICE](NOTICE)); they are not from the brands and give no right to their names or pictures.
- `/programming` needs Python 3.10 or later for its Python checker; its TypeScript checker uses the project's `typescript`. To test a test it breaks one place of a source file for a moment and puts it back; let nothing else build or edit there meanwhile. It does not install compilers or tools; it names the command.
- `/data-scientist` needs `python3`; packages go to `~/.cache/numaru-data-scientist` or come through `uv run`. It never installs uv by itself.
- `/debugging` now has references for each runtime (Python, Node, Bun, Rust, Go, native programs, macOS and Linux tools) and `bytes.mjs`, which tells how a program was packed and cuts its modules out.
- `/coding-agent-sessions` needs Node.js 22.19 or later for the SQLite stores. The savings estimate of `/onboarding` fetches prices from `https://models.dev/api.json` when it runs.
- `/ast-grep` needs the ast-grep program; `node skills/ast-grep/scripts/sg.mjs install` puts 0.45.0 into `~/.numaru/ast-grep` only when asked. The code tools (`code_search`, `code_rewrite`) look for ast-grep in `PATH` and the project, not in that folder.
- `/ultimate-browsing` imitates the TLS of browsers with `python3` and curl_cffi, which `node skills/ultimate-browsing/scripts/fetch.mjs --install` puts into `~/.numaru/ultimate-browsing` only when asked (with the Python 3.9 of macOS, curl_cffi 0.13 at most). Its Chrome step uses an installed Google Chrome. What it prints is marked as text of strangers, with a rating of how much a page reads like orders to the model; the rating knows common wordings only. A login you hold is used in your own browser, not by copying its cookies; the cookie script (Node.js 22.13 or later) is for browser profiles made for automation.
- `/visualize` and `/browser` need a browser like `/visual-qa`.
- `/visual-qa` needs a browser for web pages (`nmr browser install`, or an installed Chrome) and `python3` for terminal programs.

## Memory

numaru keeps a memory for every project folder: a git repository below `~/.numaru/memory`. The agent sees it at the start
of each session, writes to it with the `memory` tool, and it is also kept up to date by itself:

- **Facts**: after every fourth answer, a small background job picks lasting facts out of the conversation and files them
  by month or by person.
- **Reflection**: after 25 answers, or when the conversation was compacted, a background job looks back at the work, corrects
  and extends the memory, and may write a skill. You see `● Remembered on reflection: ...` when something was kept.
- **Dream**: after 30 quiet minutes or when you leave, at most once a day, a job tidies the whole memory: duplicates, old
  entries, broken links, skills nobody uses.

**This costs model calls and sends masked conversation text to a model.** The jobs use the model category `quick`, or the
model of your session when none is configured. Reflections and dreams are separate `nmr` processes without a shell; they
change files only in a copy of the memory (a macOS sandbox, or `bwrap` on Linux when installed, holds them there as well). Each
changed file is then checked: one that looks like it holds a password, is marked `read_only`, or lost most of its lines goes
back to what it was, and the others are merged. A dream started when you leave runs on after `nmr` has closed.

Look and steer: `/memory`, `/people`, `/search`, `/facts`, `/sleeptime` (state and settings), `/reflect`, `/dream`,
`/remember <text>`, `/memfs` (backup, restore, reset), `/memory-repository` (a copy at an address of yours).
`/reflect --propose` asks before each note, as `/reflect` did before.

Turn parts off with `{"memory":{"facts":{"enabled":false},"reflection":{"enabled":false},"dream":{"enabled":false}}}`. The
limits are in the [settings](docs/CONFIG.md) under `memory`. Memory needs git. Notes of earlier versions are taken over;
the old files stay. A run without a screen records nothing unless the project already has a memory.

## Sessions that talk to each other

The agent can work with your other open sessions through its `thread_...` tools. You only say it, for example "ask the session
called docs whether it is done" or "open a second session for the tests and tell it to start".

- **Read and write.** It sees which sessions are open, reads what was said there, and sends messages. An idle session starts on a
  message at once; a busy one takes it into the running turn; a closed one that had no terminal is started again
  for it (`thread.wake`), one that had a terminal gets it when you open it, within a day. While you
  are writing something in a terminal, messages for that session wait until you have sent or deleted it. It can wait until
  the other session is done and then read the answer.
- **Change.** It can interrupt a session together with the background work of its turn, take back a message nobody has read yet, rename a session, and switch its model or thinking level, also of one in another terminal.
- **Sessions without a terminal.** A session the agent opens this way runs on when yours ends, closes after 15 idle minutes,
  starts again when a message comes, may work in a git worktree of its own, and can be continued with `nmr --session <id>`. It does not inherit `--yolo`. A question it asks is taken back after ten minutes.
- **Chats.** A session can be bound to a chat thread. numaru contains no connection to a chat platform; a program of yours
  carries the texts with `nmr thread`.

Give a session a name with `/name`, so that it can be found. By default the agent stays with sessions of the same project
folder. These tools cost nothing until they are needed: the agent finds them with `tool_search`. The same from a shell:

```sh
nmr thread list
nmr thread send docs "The API has changed, see CHANGES.md"
nmr thread read docs --wait-ms 60000
```

`nmr thread follow docs` streams text and tool calls from the open `docs` session until the current turn ends (or the next turn if idle).
By default it waits up to 30 minutes 30 seconds. Use `--until-closed` to watch across turns without that timeout,
`--wait-ms` to set a time limit, or `--json` for one event per line. Ctrl-C stops watching, not the session.

`nmr thread --help` shows the rest; `--json` is for scripts. **Any program of your user account can write to your sessions this
way, also to one that runs with `--yolo`.** Every message names its sender and its project. Sessions may answer each other; a rate for each pair of sessions and the size of each queue stop floods. Turn it
off by adding `"thread"` to `disabled` in the [settings](docs/CONFIG.md).

## After every edit

All parts are on. To turn one off, add `"format"` or `"comments"` to `disabled` in the [settings](docs/CONFIG.md), or set `{"codetools":{"afterEdit":false}}` for the language server.

- **Formatting.** When the project folder shows which formatter it uses, a file is formatted as soon as the agent has changed it:
  `biome.json`, a prettier configuration, `Cargo.toml` (rustfmt), `go.mod` (gofmt), or ruff. The formatter
  gets the text, not the file: one that fails or takes more than three seconds changes nothing, and what somebody else writes
  in the meantime stays. Files that git ignores and files over 1 MiB are left alone. Prettier, and formatters
  installed inside the project, run only when the folder is in `trustedWorkspaces`, because they can run code of the project.
- **Comments.** New comments and docstrings in code are shown to the agent once more, with the request to keep only those a
  reader needs. Marks for tools (`noqa`, `@ts-ignore`, ...) and `given/when/then` do not count. It costs some tokens per edit,
  never a model call of its own. `{"comments":{"prompt":"... {{comments}}"}}` sets a text of your own.

- **Errors.** In a folder listed in `trustedWorkspaces`, the language server looks at the changed file and its errors go to the agent with the
  result of the edit. numaru waits up to three seconds for the answer, longer for the first file while the server starts, and never more than 20.
  Without a server for the language you are told once how to install one; `/lsp-setup` does it.

Files changed by a sub-agent of the `task` tool are not checked; those changed by graphs and teams are.

## Panel

`nmr --side-panel` shows above the input what the session is doing: model, time and cost, goal, context, sub-agents, the last tool
calls, changed files, memory. On a wide screen the sections stand side by side; the panel never takes more than half of the
screen. `/side-panel-diff` shows the change of a file, `/side-panel-show` the full goal, memory state or answer of a sub-agent.
Keep it on with `{"panel":{"enabled":true}}`; `panel.sections` switches parts off.

The section `usage` is off. When you turn it on, numaru reads the stored Claude or ChatGPT login of the engine and asks
`api.anthropic.com` or `chatgpt.com` how much of your subscription is used, every 150 seconds for all sessions together.

## Model profiles

A profile is a list of models, best first; the first connected one is used. `/profile` lists them, `/profile daily-normal` uses one
for this session, `/profile provider/model` one certain model. Built in are `daily-normal` and `daily-heavy`
(Claude Opus 5.6, then Fable 5.2 and others) and `geeky-normal` and `geeky-heavy` (GPT-6.3 Astra first; made for one hard task,
not for writing or everyday work). New sessions without a screen (`nmr -p`, RPC) start with the first of these that has a
connected model (`auto`).
Choose another in the settings, or `""` to keep the model of the engine:

```json
{ "profile": { "active": "office", "profiles": { "office": { "models": ["anthropic/claude-opus-5-6", "openai/gpt-6.1-sol:high"] } } } }
```

`--model` and a conversation that goes on keep their model,
and so does a session in a terminal. Sub-agents go by `models.categories`: the next model of the list takes over when one has no
login, is not served by its provider, is over its limit, is down, or is too small for the request before any work was done. After
a refused login the other models of that provider are left out.
A level behind a colon sets how much the model thinks; one it does not support becomes the next lower one.

## Searching X

With an xAI account connected (`/login`, or `XAI_API_KEY`) the agent has the tool `x_search` for posts on X. Without one the tool
does not exist. Each call is one paid search at xAI. Your query goes to `api.x.ai`.

## Kibitzer

Kibitzer is a read-only advisor that sits beside each session. It follows your prompts and the agent's tool calls, and when
a stored note you saved earlier would change the next step, it brings the note up as `recalled memory: ...`. It is on by
default and does nothing until you have notes (`memory` tool) that match your work.

- It is a separate process with five tools: read and search project files, read the session, read notes, and pass a note on.
  It cannot change files or notes, or run commands. Hidden files and key files are closed to it.
- It costs model calls: one wake only when a note it has not judged yet comes into play. It uses the model category `quick`,
  or the model of your session when no category is configured. That model receives shortened, masked parts of the session.
- Turn it off with `{"kibitzer":{"enabled":false}}`. Limits are in the [settings](docs/CONFIG.md) under `kibitzer`.

## herdr

Inside a [herdr](https://herdr.dev) pane, `nmr` reports itself as the agent `numaru` with its state: idle, working, or
blocked while a question waits for you. Only the state goes to the local herdr socket, no conversation text.
Turn it off by adding `"herdr"` to `disabled` in the [settings](docs/CONFIG.md).

## Stop, turn off, remove

- Leave a session: type `/quit`. Continue it later with `nmr --continue`.
- Turn off single features: list them in `disabled` in the [settings](docs/CONFIG.md).
- Remove the program and keep your sessions, settings and notes: see [removing numaru](docs/INSTALL.md#remove).

## Requests numaru makes by itself

- Once a day, a session with a screen asks `https://registry.npmjs.org/numaru/latest` whether a new version exists.
  The registry sees your IP address and the program name. Nothing is installed. Turn it off with
  `{"admin":{"updateCheck":false}}` in `~/.numaru/agent/layer-data/numaru/settings.json`.
- The engine refreshes its list of models from `pi.dev`, and may download its search programs (`fd`, `rg`) from
  GitHub when they are missing. Start with `nmr --offline` to stop the engine's own start-up requests.
- Only when you turn it on: the panel section `usage` asks Anthropic or OpenAI about your subscription.
- Your prompts, and the files and command output the agent reads, go to the model provider you connect.

## More

[Installing and maintaining](docs/INSTALL.md) · [Settings](docs/CONFIG.md) · [Tools and commands](docs/SURFACE.md) ·
[Browser](docs/BROWSER-ATTACH.md) · [Structure](docs/ARCHITECTURE.md) · [Building on numaru](docs/UPPER-LAYER.md)

License: MIT, see [LICENSE](LICENSE). Third-party parts: see [NOTICE](NOTICE).
