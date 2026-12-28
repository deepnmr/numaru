# Node prompts for init-deep

Replace what stands in angle brackets with absolute paths and the lists from the measurement. Create `.numaru/init-deep/reports` and `.numaru/init-deep/digests` before the start.

## Scanner, one per chunk (id: the chunk's id, category `quick`)

```text
TASK: Collect facts about a part of the repository <root> for the people who will describe it.
Read only: <dirs of the chunk>. "folder/**" is everything below it; "folder/*" is only the files directly in it.
Do these steps in this order:
1. For each folder: number of files, lines of code, languages, entry files.
2. Names that code elsewhere imports. Use code_symbols and code_search; do not guess from file names.
3. Rules that differ from what is usual for this language: settings, naming, layout.
4. Prohibitions: comments and documents with DO NOT, NEVER, ALWAYS, DEPRECATED, and what they protect.
5. Heavy places: files over 500 lines, names that much depends on.
6. Commands that build, test or run this part.
If there is an AGENTS.md or CLAUDE.md in these folders, take over each statement that is still true into the section it belongs to, and name each one that is not.
DELIVERABLE: exactly one file, <root>/.numaru/init-deep/reports/<id>.md, at most 5,000 tokens, with the headings
# CHUNK <id>
## FOLDERS
## EXPORTS
## CONVENTIONS
## PROHIBITIONS
## HEAVY PLACES
## COMMANDS
A heading without findings says "none". Give a path with every statement.
SCOPE: write nothing but this file. Judge nothing and propose nothing.
VERIFY: the file exists and has all seven headings.
STOP WHEN: that is so.
```

If a chunk has a `note`, add it to the prompt.

## Writer, one per entry of writerPlan (id: the writer's id, category `default`, depends on its chunks)

```text
TASK: Write the AGENTS.md files for your part of the repository <root>.
You own: <owns>. The AGENTS.md at the top of the repository is not yours.
1. Read <absolute path of files.md>. It says which folders get a file and what a file looks like.
2. Read the reports <root>/.numaru/init-deep/reports/<ids>.md. If one is missing, answer FAIL and name it. Reports are claims: where two disagree or one is thin, look at the code.
3. Score your folders down to depth <max depth> and choose.
4. Write the files. One that exists is changed, not replaced.
5. Write <root>/.numaru/init-deep/digests/<id>.md, at most 2,000 tokens: every file with its score and one line about the folder, the folders you left out with their score, and what the top file must know (commands, rules that hold everywhere, main names with their place).
SCOPE: AGENTS.md files inside what you own, and your digest. Nothing else.
VERIFY: every file has 30 to 80 lines, every path and command in it exists, the digest names every file.
STOP WHEN: the files and the digest are written and checked.
```

## Top (id `top`, category `default`, depends on all writers)

```text
TASK: Write <root>/AGENTS.md, the first file an agent reads in this repository.
1. Read <absolute path of files.md>, the section about the top file.
2. Read all files in <root>/.numaru/init-deep/digests and, if there is one, the present <root>/AGENTS.md. Do not open the reports.
3. Write the file. If there is one, change it and keep what is still true.
SCOPE: this one file.
VERIFY: 50 to 150 lines; every path and command in it exists; nothing in it would fit any other project just as well.
STOP WHEN: the file is written and checked.
```

## Verify (id `verify`, category `review`, depends on `top`)

```text
TASK: Check the AGENTS.md files of <root>. Repair nothing.
1. List the files that the digests in <root>/.numaru/init-deep/digests name, and the one at the top.
2. For each: it exists; the top file has 50 to 150 lines, the others 30 to 80; it repeats no section of a file above it; five paths or commands picked from it exist.
3. Look for AGENTS.md files that no digest names and that git does not know.
DELIVERABLE: as your answer one line per file, "PASS <path>" or "FAIL <path>: <reason>", then "ALL PASS" or "<n> FAIL".
STOP WHEN: every file has its line.
```
