# Known limits

State of numaru 0.1.1, tested with mitdol 0.1.2 on 2026-12-27. 한국어: [KNOWN-LIMITS.ko.md](KNOWN-LIMITS.ko.md).

## In short

numaru's permission rules reduce accidents. They are not a wall. A program you allow runs with all the rights of
your user account. If a project, a web page or a tool may be hostile, run numaru in a virtual machine or
under a separate account that holds no secrets.

## Open security findings

Of 281 findings from one AI review, 66 remain open. One later finding brings the total to 67: 1 serious, 17 medium, 49 low.
No person or outside company has audited numaru.

**Serious (1)**

1. Rules that keep secret files away from the model apply to the file tools and to paths visible in a shell command.
   A program you allow can still open such files by itself, and its output can reach the model.

**Medium (17)**

Permissions and settings

2. A shell command can change numaru's own permission settings without a question. Direct edits with the file tools do ask.
3. Protection of numaru's and the engine's settings folder does not cover programs you allow to run.
4. The "read a file before changing it" check can miss a file when a path is written in an unusual way.
5. Merging a sub-agent's work asks once for the whole merge. It does not check each file against your write rules or show the full change.

Text the model may trust too much

6. A goal set by the model stays in later turns. Text from a file or page that got into it can keep steering the work.
7. The same holds for descriptions of saved notes, also in later sessions and other projects. Automatic memory picks what it keeps from the conversation by itself, so text of others that got into it may stay; look with `/memory`. Reflections and dreams have no shell; their tools read and write only in their copy of the memory, and read the input files of the job. What they changed is kept only when these limits were in force. These jobs load no extension you installed, so they cannot use a model provider that an extension registers. The sandbox around the jobs limits writing to that copy and parts of the engine's `agent` folder, not reading or the network. Linux without `bwrap` and Windows have no sandbox; set `memory.reflection.sandbox` to `required` to run none of these jobs there.

Browser

8. With ego lite, text typed into a page is briefly visible to other programs of your computer. Do not let numaru type passwords there.
9. With ego lite, a page that changes at the wrong moment can make a click or text land on another element.
10. With ego lite, pages of your internal network can be opened without a question.
11. With playwright, internal addresses are checked, but a hostile site may get around the check.

Background work

12. and 13. (two findings, one cause) Records of background commands are private files, but another program of the same
    account could alter them and make numaru stop the wrong process.
14. Git steps of sub-agents block the session for up to 30 seconds each, and very large changes fail.

Installation and screen control

15. `nmr upgrade` proves by a signature that a bundle is one of numaru's own. A first installation with `npx numaru` cannot: the package brings its own keys, so you trust npm and GitHub there. The engine archive on its own, outside a bundle of numaru, is not signed.
16. On macOS another program of the same account may be able to use the screen helper and the rights you gave it.
17. On macOS such a program could also replace the helper together with its checksums.

Screen control is off by default. If you never turn it on and never give the helper macOS permissions, 16 and 17 do not apply.

Session history

18. If masking a secret-like filename makes it match another filename, you may open a different conversation in your workspace or within the scope you approved.

## Verification scope

| Scope | Result |
|---|---|
| 178 checks run with mitdol 0.1.2 | 177 passed, 1 failed, 0 inconclusive |
| Not run for this release | 63 of 241. Earlier results do not count as passes. |

Y77 failed the original persistence requirement: by design, app permissions are requested again after a restart.
Y34 and Y38 await human confirmation. The other checks not run, and why, are listed in `docs/CHECKLIST.md` of the source repository; that file is not part of the installed package.

## Platforms

| System | State |
|---|---|
| macOS, Apple Silicon | Installed, started and removed in a test account folder. The tests ran here. |
| macOS, Intel | Not tested. There is no ready-made screen helper. |
| Linux | Screen control was tested in Ubuntu 24.04 containers with an earlier engine. Installing and using numaru as a whole was not tested. GNOME and KDE were not tested. Wayland cannot take pictures or type. |
| Windows | Experimental since 2026.12.30-5. On Windows 11 ARM64 (26200, a virtual machine) with Node.js 22.24: installation, `nmr upgrade`, `nmr rollback`, `nmr doctor`, a home folder with a blank and Korean letters, and conversations with the scripted model with tools, sub-agents and background commands. See "On Windows" below. The screen helper was tested on Windows Server 2022. |

## On Windows

Windows is experimental. It was not run with a real model, with the interactive screen or on an x64 computer.

- Git for Windows is needed: the `bash` tool, background commands, monitors and memory (git repositories) use it.
- In the run of 2026-12-30, of the 152 scenarios that run with the scripted model, 94 passed on Windows (the same version passed 140 on macOS; the other 12 need a Chromium and an engine archive the test computer did not have). The 58 that did not pass on Windows: scenarios whose test program uses Unix tools (`mkfifo`, `ps`, symbolic links, fake programs written as shell scripts, Python), those that need Chromium, and the limits below.
- Messages between sessions (`thread`) are not available.
- Windows has no permission bits that close a file or folder to everyone but its owner. Settings, sessions and memory are protected as far as the access list of your user folder protects them, and numaru does not check it. Do not install outside your home folder on a computer that several people use.
- Background commands that outlive a killed numaru are not found and ended at the next start (the start time of a process is not known). Stopping ends the process and its children at once, without a signal.
- The worktree isolation of `task`, the watch for a new file, the automatic sync of the model list (`ocx`), the download of `rg`, a background command under `--yolo` and the result report of `session_open` were not seen to pass on Windows. Whether the test program or the product is at fault was not settled.
- `nmr` is a batch file (`nmr.cmd`). When another program passes arguments without escaping them by the rules of cmd, an `&`, `|` or `%` inside an argument can be read as a command. Do not pass text you do not trust as an argument. After Ctrl+C, cmd may ask whether to terminate the batch job.
- An argument with a line break is cut short on its way through the batch file. Give a request of several lines on standard input or as `@file`. When the path of the home folder or of Node.js has letters outside ASCII, the launcher switches the code page of the console to UTF-8 (65001) and does not switch it back.
- Windows looks for a program that is given by its name alone in the working folder before PATH. Where numaru calls `git` by name (memory, teams, the panel and others), a `git.exe` that lies in the project folder can be run instead. Do not use it in a repository you do not trust.
- When a session ends while another process holds the folder with the copy of the conversation that the picking of facts used, the folder cannot be removed and may stay (below `.numaru\memory`).
- Every start runs Node.js twice (about 0.4 seconds).

## Other limits

Session history identifies a workspace by path alone. A recorded path that differs from the current directory's physical absolute path requires `crossWorkspace: true` and user approval. If a real directory replaces a former link at the same path, or another project reuses that path, the record cannot distinguish the old directory from the new one.

- If a local record disappears during a read, the skipped-line count may remain. It reveals nothing about other workspaces and is not counted above.
- Messages between sessions: any program of your account can write to your sessions, also to one started with `--yolo`. The message names its sender, but a model may still follow it. Not available on Windows. A session nobody has written to yet cannot be found again once it is closed. Open in two terminals, a session gets its messages only in the one opened last. A closed session that had no terminal is started again by a message and then uses your model account; `thread.wake` false stops that. One that had a terminal waits for you. A question about permission in a session without a terminal takes only a refusal from a chat or a program; you approve it with `nmr thread answer` at a terminal. A program that opens a pseudo-terminal of its own can imitate that. Sessions may answer each other without a limit on the number of turns; only a rate for each pair and the size of the queue hold them.
- Claims of a final answer are compared with the checks that ran by fixed rules in English and Korean. In an independent measurement on 13 final answers, the rules detected only 1 of 51 claims and flagged only 1 of 40 unsupported claims. They also produced four false positives. We subsequently fixed those four cases on the same sample. The fixes have not been independently tested on a fresh sample. So by default the result is only recorded (`claims.nudge` turns the notice on).
- `/github` seals a secret with numaru's own code of the published method. It was compared with the published examples, not with the real GitHub.
- Old proof in `.numaru/` (screenshots, pictures, handoffs, folders of finished work) is deleted after 30 days without a change. `evidence.retentionDays` 0 keeps it.
- `/agreements` shows `recorded xN`. A new rule starts at 0, and the count rises when the model that extracts facts sees you complain of a break. It can miss one or count one too many, and counts of versions up to 2026.12.31-2 may also contain the first mention of a rule and its repetitions; `/agreements ack <id>` resets a count. No agreement is a permission.
- `/bug` masks what looks like a secret. Read the file before you give it to anybody.
- Locks and the search for running sessions work within one computer. Do not use one `~/.numaru` from two computers at the same time, for example over a network folder. A process that hangs while it holds a lock keeps it; the message names the process to end.
- Formatting, the comment check and the check with the language server follow edits of the main session, graphs and teams, not those of `task` sub-agents or of shell commands. The comment check reads code without a full parser and can be wrong in rare places.
- A language server says when it is done with a file only if it can. When an answer does not come in time, `code_diagnostics` says "not confirmed"; the check after an edit then stays silent. Problems that an edit causes in other files are not part of that check. A TypeScript 7 compiler above the folder numaru was started in is not used.
- Read-only helpers (`explore`, `plan`, `review`) can run shell commands that only read. The list is short on purpose, and a command that is not understood is refused. `explore` also searches and reads the web, as far as those tools are on; everything it fetches goes to its model. The language server tools work for it only in a folder you trust.
- Proof of a ulw-loop run is compared with the files of the project only inside a git repository, for the folder of the session and not for another worktree. When reading the files takes git longer than ten seconds, nothing is compared. A result file you put outside `.numaru/` counts as a change.
- `check-test-junk.mjs` reads line by line, without a parser: an assertion spread over several lines is missed, and test code inside a string is reported. Pinned prose and searched source are found in JavaScript, TypeScript and Python only. `mutation-proof.mjs` shows one mistake at a time; if it is killed hard, the source stays broken until its next call for that file (`--restore`), and the copy it needs lies in the temp folder.
- Helpers of graphs and teams belong to one session. Records that a version before 2026.12.29-12 wrote do not name it, so `task_output` does not show them; `workflow` still does.
- The panel cannot stand beside the conversation or react to the mouse, and it does not know the cost of sub-agents. The size of the context is shown only for models listed in the model file of the engine, for example those of opencodex.
- `/onboarding` asks before it remembers something, but that is an instruction to the model, not a lock. The background extraction of facts (`memory.facts`) goes on reading the conversation, as in every session.
- The working skills are instructions to a model. How well they are followed depends on the model.
- `/frontend` leads to outside catalogs that may change or disappear. It was tried with a real model on two small pages only. The brand designs describe how sites looked when their authors wrote them. The 57 sheets of directions come from one mould, and many of their colors are too weak for text; the skill says so, but whether the contrast is worked out is up to the model.
- `faithful.mjs` of `/ulw-research` finds a number, date or quotation that no kept source has. It does not see a right number in a wrong sentence, a number that happens to stand elsewhere in the source, numbers written as words, or figures inside a drawn chart; that is left to the helper who reads each sentence, and to the model that calls both. Whoever types "same" for every sentence is believed. Nothing stops a model that never calls the program; the instructions tell it to. Units are compared for percent, points, five currencies, time and common measures, not for "homes" or "people".
- `draft-guard.mjs` reads the source, not the rendered page. It does not see styles from a package, class names put together while the program runs, or two rules that only make a line together; a color it cannot tell is not reported. It cannot know that you asked for something: what you wanted by name stays.
- `capture.mjs --flow` waits a fixed moment after each step and holds requests of the page only, not those of a service worker or a WebSocket. Changing to another item while an answer is late, and coming back after a reload, are left to the project's own tests or the browser tool.
- `measure.mjs` measures the page as it stands after loading: not what lies in closed dialogs, inside scrolled boxes, shadow roots, frames or a canvas, nor below 16,000 pixels. It tells the browser that a control is under the pointer, so changes that a script makes on hover are not seen. Logos and pure decoration count as text; mark them with `data-measure-ok="contrast"`. Bars and series of `/visualize` are only checked where the page carries the `data-` names.
- `/coding-agent-sessions` prints the records of other products as they are. They go into the conversation and to the model provider; only the masking of tool results hides secrets in them. Of the 29 products, only numaru, Claude Code, Codex, Antigravity CLI and one other were tried with real records.
- `/visual-qa` draws terminal programs with a small terminal of its own; rare control sequences may look different from your terminal. Images inside a terminal are not shown.
- The main session does not go on to `models.mainFallback` when the context is full; it is compacted instead. Only sub-agents that have done nothing yet go on. The engine decides this for the main session.
- `x_search` cannot renew an xAI login that has run out. Use a model of xAI once, or `/login`.
- `nmr` remembers the Node.js program used at installation. If you remove that Node.js, install again.
- An installed copy cannot be moved to another folder or account.
- An image request may be answered by another model than you asked for. The result names both.
- The macOS screen helper is not signed by a registered developer. After each helper update, macOS asks for its permissions again.

## Reporting a security problem

Use "Report a vulnerability" on the Security page of the GitHub repository. Do not put details in a public issue.
