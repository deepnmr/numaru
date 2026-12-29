---
name: ast-grep
description: "Finds and rewrites code by its syntax tree in 25 languages. Use when the target is a code shape (every call, class or import like X, a codemod, YAML rules); for text or file names use rg."
---

# ast-grep

ast-grep parses a pattern as code of the chosen language and matches it against the syntax trees of the files. Use it whenever the answer depends on the shape of the code and not on its bytes. `DIR` is the folder of this file. `LIB` is `third-party/ast-grep` beside the folder `skills`: take the absolute path of `DIR` and put `third-party/ast-grep` in place of `skills/ast-grep` at its end. `LIB/ast-grep-skill` holds the reference texts of the ast-grep-skill project, unchanged. Where they say `python3 scripts/ast_grep_helper.py <command>`, run `node DIR/scripts/sg.mjs <command>`; where they say `install.sh` or `install.ps1`, run `node DIR/scripts/sg.mjs install`.

## Which tool

| Need | Use |
|---|---|
| Find a shape once | `code_search` with `pattern`, `lang`, `path` |
| See what a rewrite would do | `code_rewrite`: a preview, it writes nothing |
| Write a rewrite, full or JSON lists, globs, context lines | `node DIR/scripts/sg.mjs search` / `replace` |
| Lint rules of the project (`sgconfig.yml`, `rules/`), rule tests, scaffolds | `node DIR/scripts/sg.mjs scan` / `test` / `new` |
| A string, a comment, a license header, part of a name, a regular expression | `rg`, not this skill |
| What a name refers to, types, whether it throws | `code_definition`, `code_references`, `code_diagnostics` |

`code_search` and `code_rewrite` stop at 1000 matches, cut their text at `codetools.maxChars` and ignore the project's `sgconfig.yml`. They need a program called `ast-grep` on PATH or in `node_modules/.bin` of a trusted project. When they say it is missing, run `node DIR/scripts/sg.mjs doctor`; flags, exit codes and installing are in `DIR/references/helper.md`.

## Three things that decide most failures

1. **No regular expressions.** `$NAME` is one node, `$$$` or `$$$NAME` any number of nodes. `$$$` fills greedily; the heading in `patterns.md` calls it lazy, but its text describes the greedy way. `foo|bar` is a bitwise or, `.*`, `\w` and `[a-z]` do not parse. Need one of them: `rg`, or one search per alternative. Table: `LIB/ast-grep-skill/pitfalls.md` §1.
2. **The pattern must be complete code.** `def $F($$$):` fails because of the colon, write `def $F($$$)`. `function $NAME` fails, write `function $NAME($$$) { $$$ }`. Per language: the same file, §2.
3. **`--json` makes ast-grep ignore `--update-all`.** The run prints JSON and changes no file. Preview and writing are two runs; `sg.mjs replace --apply` does both. The same file, §9.

`node DIR/scripts/sg.mjs validate '<pattern>' --lang <lang>` finds the first two offline, without ast-grep. `search` and `replace` run it first and refuse with exit 2; `--force` runs anyway when you are sure.

## Rewriting

1. Search: `code_search`, or `node DIR/scripts/sg.mjs search '<pattern>' --lang <lang> <path>`.
2. Preview: `code_rewrite`, or `sg.mjs replace '<pattern>' '<rewrite>' --lang <lang> <path>` without `--apply`.
3. Read the preview: how many matches, in how many files, and each place.
4. Wrong: change the pattern and go back to 1. Never skip the preview.
5. Right: `sg.mjs replace ... --apply`. It previews again, then writes, and says how many matches in how many files.
6. Check the result: a search for the old shape finds nothing, `code_diagnostics` and the tests stay clean.

## Zero matches although the code is there

In this order, and say what each step showed instead of trying variants blindly:

1. `sg.mjs validate` catches regular expressions, missing bodies and Python colons.
2. The language: `.tsx` needs `tsx`, not `typescript`, or JSX does not parse.
3. The parsed pattern: `ast-grep run -p '<pattern>' --lang <lang> --debug-query=ast --stdin <<< '<sample>'`. `ERROR` nodes mean the pattern is broken.
4. The tree of the code you want to hit: give a piece of it as the pattern, `ast-grep run -p '<piece of that code>' --lang <lang> --debug-query=cst <file> 2>&1 >/dev/null | head -40`. It shows each `kind` and field. The dump describes the pattern, not the file, and goes to stderr, hence the redirections.
5. The playground at https://ast-grep.github.io/playground.html with code and pattern side by side.

## Inline pattern or YAML rule

Inline (`-p`, `code_search`) for one question, a simple shape, exploring. A YAML rule under `rules/`, run with `sg.mjs scan`, when the rule is kept or runs in CI, needs `constraints`, `transform`, `inside`/`has` or combined logic, an automatic `fix:`, or tests with `sg.mjs test`. In a GitHub workflow `sg.mjs scan --format github` turns findings into annotations on the pull request; `--report-style short` only shortens the text. Schema: `LIB/ast-grep-skill/yaml-rules.md`; project setup with `ruleDirs`, `utilDirs` and custom languages: `LIB/ast-grep-skill/sgconfig.md`.

A one-off rule needs no file:

```bash
node DIR/scripts/sg.mjs scan --inline-rules 'id: no-todo
language: TypeScript
severity: warning
rule: { pattern: TODO }' src/
```

## What to read

| When | Text |
|---|---|
| Starting a task in a language | `LIB/ast-grep-skill/recipes.md`, patterns to copy |
| A pattern does not match as expected | `LIB/ast-grep-skill/patterns.md`: meta-variables, names, strictness |
| Zero matches surprise you | `LIB/ast-grep-skill/pitfalls.md` |
| The helper is not enough: run, scan, test, new, lsp | `LIB/ast-grep-skill/cli.md` |
| YAML rules and project configuration | `yaml-rules.md`, `sgconfig.md` in the same folder |
| Installing fails | `DIR/references/helper.md`, then `LIB/ast-grep-skill/install.md` for release archives |

`install.md` also names global installs (`brew`, `npm install -g`, `cargo install`, `pip`, `scoop`). Run those only when the user asks for them.

## Always

- Check a pattern you built with `sg.mjs validate` before the first search.
- No write without a preview you have read. `code_rewrite` and `replace` without `--apply` are previews.
- Calling ast-grep yourself: preview with `--json=compact`, write in a second run with `--update-all`.
- Single quotes around patterns in a shell: in double quotes the shell turns `$VAR` into nothing.
- With `--stdin` always give `--lang`; there is no file ending to guess from.
- Call `ast-grep`, not `sg`. Since 0.45.0 `sg` is deprecated, and on Linux `sg` is often setgroups; `sg.mjs` checks that.
- Tell the user the number of files changed, not only the number of matches.

## Not for this

Types, scopes and data flow (use the language server tools), several repositories at once (run per repository), and text that has no syntax.
