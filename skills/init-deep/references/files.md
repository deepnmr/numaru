# Which folders get a file, and what is in it

## Score

Each sign gets a level: 0 below half its threshold, 1 from half the threshold up to it, 2 above it. A yes/no sign is 2 for yes and 0 for no. The score is the sum of weight times level, at most 34.

| Sign | Weight | Threshold | How to find out |
|---|---|---|---|
| Files | 3 | more than 20 | count |
| Subfolders | 2 | more than 5 | count |
| Share of code | 2 | more than 70% of the files | count |
| Own settings | 1 | yes/no: a configuration of its own | look |
| Module border | 2 | yes/no: an entry file such as `index.ts` or `__init__.py` | look |
| Names | 2 | more than 30 functions, classes, types | `code_symbols` |
| Exports | 2 | more than 10 | `code_symbols`, `code_search` |
| Used elsewhere | 3 | more than 20 references from outside | `code_references` |

Example: 12 files (level 1, 3), 2 subfolders (0), 80% code (2, 4), an `index.ts` (2, 4), 40 names (2, 4): score 15.

- The top folder always gets a file.
- **Above 15**: yes.
- **8 to 15**: yes, when the folder is a subject of its own with rules or places that the file above does not explain.
- **Below 8**: no. If it has one surprising rule, that rule goes into the file above.
- Nothing deeper than the greatest allowed depth.

## Writing

When there is a file already, read it and change it with `edit`: keep what is still true, also what people have added by hand. Use `write` only where no file is. Say only what a reader would not guess; short lines instead of sentences. Every path and command must exist: check it before you write it down.

## The top file, 50 to 150 lines

```markdown
# <project>

Written <date> for commit <short hash> on <branch>.

## Overview
<one or two sentences: what it is, what it is built with>

## Structure
<tree of the folders whose purpose is not clear from the name>

## Where to look
| Task | Place | Note |

## Main names
| Name | Kind | Place | References | Role |
<leave out for fewer than 10 files, or when nothing could measure them>

## Conventions
<only what differs from the usual for this language and framework>

## Do not
<what is forbidden here, with the reason>

## Commands
<build, test one file, test all, run, release; "not run" where it was not tried>

## Notes
<traps>
```

## A lower file, 30 to 80 lines

- One line that says what the folder is for and why it has a file.
- **Structure** only with more than five subfolders.
- **Where to look** always.
- **Conventions** and **Do not** only where they differ from the files above.

Nothing that already stands in a file above it.
