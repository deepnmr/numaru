# sg.mjs, the helper of the ast-grep skill

`node DIR/scripts/sg.mjs <command>` wraps the `ast-grep` program. It needs only Node; it is the same on every system. Global options come before the command: `-q` drops the lines it writes to stderr about what it runs, `--timeout <seconds>` changes the limit of each ast-grep run (300 s, five minutes).

## Commands

| Command | What it does |
|---|---|
| `search <pattern> [path...]` | Checks the pattern, then `ast-grep run -p ... --json=compact`. Prints matches by file as `file:line:column  text` (lines and columns from 1) and a last line with matches and files |
| `replace <pattern> <rewrite> [path...]` | Checks pattern and rewrite. Without `--apply` a preview: every place with `-> new text`, nothing written. With `--apply` the preview run, then a second run with `--update-all` |
| `scan [path...]` | Runs YAML rules. `-c sgconfig.yml`, `-r rule.yml`, `--inline-rules '<yaml>'`, `--report-style rich\|medium\|short` (how much text each finding gets; short is one line each), `--format github\|sarif` (machine output: `github` prints workflow commands that GitHub Actions turns into annotations on the pull request, `sarif` a SARIF report for code scanning), `-U` writes the fixes |
| `test` | Snapshot tests of rules. `-c sgconfig.yml`, `-t <dir>`, `-U` updates the snapshots |
| `new project\|rule\|test\|util [name]` | Scaffolds with `ast-grep new`; `--lang`, `-y` takes the defaults |
| `validate <pattern> [--lang L]` | Offline check, never starts ast-grep. Prints `hint:` lines and ends with 2, or ends with 0 |
| `langs` | The 25 languages with their file endings, and the short names `--lang` accepts (`ts`, `js`, `py`, `rs`, `kt`, `sh`, `cs`, `yml`, ...) |
| `doctor` | Versions, which ast-grep would run, its `--version`, and whether `code_search` can see it |
| `install` | See below |

Options of `search` and `replace`: `--lang L` (canonical names or the short ones), `--globs G` as often as needed (`'!**/*.test.ts'` leaves files out), `-C N` context lines (search), `--json-out` the raw array instead of the listing (search), `--force` runs a pattern the check refused.

## What the check refuses

- `\w`, `\d`, `\s`, `\b`.
- `.*` and `.+` that do not follow a `$`.
- Character classes with a range or a negation, such as `[a-z]`, `[0-9_]` with a range, `[^x]`. An index such as `$A[0]` passes.
- A `|` between two words outside string literals, unless the pattern also has `||`. This also stops a TypeScript union type such as `string | number`; when you mean one, use `--force`.
- Python: a `def` or `class` line that ends with `:`.
- JavaScript, TypeScript, TSX: `function NAME` with nothing after it. Go: `func NAME`. Rust: `fn NAME`.

The check is a heuristic. It cannot prove that a pattern parses; `--debug-query=ast` can.

## Exit codes

0 done (also: no matches, nothing to rewrite), 1 wrong call or unknown language, 2 the check refused the pattern, or no install method worked, 3 no ast-grep found, 4 ast-grep failed (its stderr follows), 5 the time limit ran out.

## Which program runs

The first of these that exists and runs: the path in `NUMARU_AST_GREP`; numaru's own copy in `~/.numaru/ast-grep/bin` (`NUMARU_HOME` moves `~/.numaru`); `ast-grep` on PATH; `sg` on PATH; `node_modules/.bin/ast-grep` of the current folder; `ast-grep` and `sg` in `/opt/homebrew/bin` and `/usr/local/bin`. A program called `sg` counts only when its `--version` names ast-grep, because on Linux `sg` is usually setgroups.

`code_search` and `code_rewrite` look elsewhere: `ast-grep` on numaru's PATH, then `node_modules/.bin` of a trusted project. The copy in `~/.numaru/ast-grep/bin` is seen by them only if that folder was on PATH when numaru started.

## Installing

`install` does nothing when an ast-grep is found already. Otherwise it puts version 0.45.0 into `~/.numaru/ast-grep/bin`, by the first method that works:

1. `npm`: installs `@ast-grep/cli@0.45.0` with scripts turned off into `~/.numaru/ast-grep/npm` and copies the program for this system out of it.
2. `github`: downloads `app-<target>.zip` of the release from https://github.com/ast-grep/ast-grep/releases and takes `ast-grep` out of it. Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-unknown-linux-gnu`, `x86_64-unknown-linux-gnu`, `aarch64-pc-windows-msvc`, `x86_64-pc-windows-msvc`.

Every copy must answer `--version` as ast-grep, or it is removed again. `--method=npm` or `--method=github` uses one method only, `--no-fallback` stops after npm, `--version=X` takes another release. `--method=project` runs `npm install -D @ast-grep/cli@0.45.0` in the current folder instead; it changes `package.json`, so only when the user wants ast-grep in the project.

Nothing is installed globally. When both methods fail, the helper lists the global ways (Homebrew, Cargo, pip, Scoop, `npm install -g`); offer them to the user and run one only with their consent.

## Calling ast-grep directly

The output of `--json=compact` is an array of objects with `file`, `range.start` and `range.end` (`line` and `column` from 0), `text`, `lines`, `language`, `metaVariables` and, with `-r`, `replacement`. `jq '.[].file'` lists the files. Without `--json` ast-grep prints colored text for people. Patterns can come from a sample: `echo 'console.log("hi")' | ast-grep run -p 'console.log($MSG)' --lang js --stdin`.
