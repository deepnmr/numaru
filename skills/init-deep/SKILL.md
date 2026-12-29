---
name: init-deep
description: "Writes AGENTS.md files for a repository: one at the top and one for each folder that deserves it. Use when a project's structure, commands and rules shall be written down for agents."
---

# AGENTS.md for a whole repository

An agent that opens this project should know from a few short files where things are, how to build and test, and what is unusual here. You measure the repository, let helpers read it in portions, and keep the raw material out of this conversation.

Options in the request: `--create-new` writes everything afresh; `--max-depth=N` sets how deep files may lie (3 when it is left out). Without options the existing files are brought up to date and missing ones added.

**The one rule: this session never opens a scanner's report or a node's raw output.** It reads the measurement, the verdict of the last node, and at most one digest when a repair needs it. The repository may be a hundred times larger than your context; the stages in between are there to shrink it.

Track the five steps with `todo`.

## 1. Measure

`node <folder of this file>/scripts/measure.mjs --max-depth <N>`

It counts tracked source without dependencies, build output, lock files and binaries, cuts it into chunks of about 400 KB, and answers with a `route`:

| `route` | Meaning |
|---|---|
| `inline` | fewer than four chunks: a graph would cost more than it saves. Take the short way below |
| `graph` | one graph: a scanner per chunk, a writer for every twelve scanners, one node for the top file, one that checks |
| `too-large` | more nodes than `graph.maxNodes` allows (64 unless changed; pass `--max-nodes`). Run one graph after another, one per top folder, and one last node for the top file |

Read the AGENTS.md or CLAUDE.md at the top yourself, if there is one. With `--create-new`, the present files are still read first by the scanners, because much in them is true. Delete them only after the user has agreed or if git has them unchanged.

## 2. Read: scanners

One node per chunk, category `quick`. A scanner collects; it does not judge and writes no AGENTS.md. Its report is one file, `.numaru/init-deep/reports/<chunk>.md`, of at most 5,000 tokens.

## 3. Write: writers

One node per entry of `writerPlan`, category `default`, depending on its scanners. It owns the folders under `owns` and no others, decides which of them get a file, writes the files, and leaves a digest of at most 2,000 tokens in `.numaru/init-deep/digests/<writer>.md`.

## 4. Top file and check

- `top`, category `default`, depends on all writers. It reads the digests and the present top file, never the reports, and writes `AGENTS.md` at the top.
- `verify`, category `review`, depends on `top`. It answers with one line per file: `PASS <path>` or `FAIL <path>: <reason>`.

The AGENTS.md at the top of the project is a protected file, because every later session obeys it: numaru asks the user before each write to it and refuses after five minutes without an answer. Say so before you begin. After a refusal report what the file would have held; never write it through the shell instead. Lower files are not asked about.

The prompts for all four kinds are in `references/nodes.md`, the scoring and the form of the files in `references/files.md`, both in the folder of this file. Read `nodes.md`. Put the absolute path of `files.md` into the prompts that ask for it; the helpers read it themselves.

Start everything as one graph with `workflow` (key `init-deep-<date>`), and end your turn or do something else until it wakes you. A `FAIL` line is a finding, not a failed node, so the run is completed and `send` and `retry` are refused. For every `FAIL`, `amend` the run: the whole definition again, with the exact reason added to the prompt of the writer that owns the file (of `top` for the top file). That node, `top` and `verify` run once more in the same run, the others keep their results. Do not repair files yourself from reports. After three rounds with the same failure, tell the user what is left.

## The short way (`inline`)

1. Send two to four `explore` helpers at once: structure and entry points; commands and settings that differ from the usual; rules and prohibitions in comments and documents; tests.
2. Meanwhile look at the code yourself: `code_symbols` for the outline, `code_references` for the names that much depends on, `code_search` for shapes. If neither works for the language, say in the file that the weight of the names was not measured.
3. Score the folders and write the files by `references/files.md`.
4. Check each one as the `verify` node would.

## 5. Record

Ask the user, unless the request or an earlier record says it: shall the files stay on this computer (`local`) or belong to the repository (`committed`)? Without an answer leave the mode out; then it is `committed` when git tracks the top file, else `local`.

`node <folder of this file>/scripts/snapshot.mjs --mode <local|committed>`

- It writes `.numaru/init-deep.json`: the commit, the number of files and lines, the time. numaru compares with it later and mentions when the files have fallen behind.
- `local` adds a marked block to `.git/info/exclude`, so that git does not show the files. `committed` takes that block out again. Files that git tracks already stay visible in both modes.
- In the mode `committed` the user decides about the commit. If they want one, follow the git skill.

Then remove `.numaru/init-deep/`. Only the record stays.

## Report

Say in a few lines: mode, size and route, files written, updated and left alone with their number of lines, folders that were looked at and got none, what `verify` said, and what nobody could find out. One line says where the files went: `Delivery: local`, `Delivery: committed, not committed yet`, or `Delivery: committed in <commit>` when the user wanted a commit.

## Common faults

- A file for every folder. Most folders are covered by the one above.
- A lower file that repeats the upper one.
- Sentences that fit any project ("write clean code"). Delete them.
- Commands that nobody ran. The writer runs what is quick and harmless, and marks the others "not run".
- Copying what comments claim. They are claims too; the code decides.
