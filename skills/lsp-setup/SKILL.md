---
name: lsp-setup
description: "Sets up a language server so code_diagnostics, code_definition, code_references, code_symbols and code_rename work. Use when a project needs one or a code tool says a server is missing."
---

# LSP setup

numaru's code tools talk to a language server per file ending. This skill finds out which languages a project has, installs the server, names the settings entry and proves with a real exchange that the server answers. `DIR` is the folder of this file. The texts per language are in `DIR/references/`; each holds install ways per system, the settings entry, other servers and known problems.

## 0. Choose the text first

Take the ending of the file and read its text **before** you install or configure anything.

| Endings | Text |
|---|---|
| `.ts .tsx .js .jsx .mjs .cjs .mts .cts .vue .svelte .astro` | `DIR/references/typescript.md` |
| `.py .pyi` | `DIR/references/python.md` |
| `.go` | `DIR/references/go.md` |
| `.rs` | `DIR/references/rust.md` |
| `.c .cpp .cc .cxx .c++ .h .hpp .hh .hxx .h++` | `DIR/references/c-cpp.md` |
| `.java` | `DIR/references/java.md` |
| `.kt .kts` | `DIR/references/kotlin.md` |
| `.cs .razor .cshtml` | `DIR/references/csharp.md` |
| `.swift .objc .objcpp` | `DIR/references/swift.md` |
| `.rb .rake .gemspec .ru` | `DIR/references/ruby.md` |
| `.php` | `DIR/references/php.md` |
| `.dart` | `DIR/references/dart.md` |
| `.ex .exs` | `DIR/references/elixir.md` |
| `.zig .zon` | `DIR/references/zig.md` |
| `.lua` | `DIR/references/lua.md` |
| `.sh .bash .zsh .ksh` | `DIR/references/bash.md` |
| `.yaml .yml` | `DIR/references/yaml.md` |
| `.tf .tfvars` | `DIR/references/terraform.md` |
| `.dockerfile`, `Dockerfile`, `Containerfile` | `DIR/references/dockerfile.md` |
| `.hs .lhs` | `DIR/references/haskell.md` |
| `.jl` | `DIR/references/julia.md` |

## 1. Detect

```bash
node DIR/scripts/detect.mjs <project folder>            # report, the current folder when none is given
node DIR/scripts/detect.mjs <project folder> --json     # the same for programs
node DIR/scripts/detect.mjs <project folder> --snippet  # the codetools section with every entry that is missing
```

For each language found it says the entry numaru would use, whether that entry is numaru's own, the user's or missing, whether the program is found (and whether only in the project's `node_modules/.bin`), the install command, endings no entry covers, other servers that are installed, and the entry to add. `--settings <file>` reads another settings file.

## 2. Install

Run the install of the language text. Prefer the way that stays in the project (`npm install -D ...`); numaru finds `node_modules/.bin` once the folder is trusted. Everything else (Homebrew, apt, `go install`, `rustup`, `gem`, `dotnet tool -g`, `pip`, `uv tool`, `ghcup`, `npm -g`) changes the user's machine: offer it and run it only when the user agrees. Then confirm with `command -v <program>`. A program in a folder that was not on PATH when numaru started is not seen until numaru restarts with it, or until the entry names its absolute path.

## 3. Configure

numaru has entries for `typescript`, `python` (pyright), `go` and `rust`; they need nothing when their program is installed. Other languages, other programs and extra endings need an entry in `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "<key>": { "command": "<program>", "args": ["<arg>"], "extensions": [".ext"] }
} } }
```

- `command`, `args` (may be `[]`) and `extensions` are required, `initialization` (options for the server) may follow; any other field makes the whole file invalid. `detect.mjs` reports such problems.
- An entry of the user replaces numaru's entry of the same key; numaru's keys come first, new ones after, in file order. For each file numaru starts the **first** entry whose `extensions` holds its ending. There is no priority and no way to turn an entry off: move endings between entries, or give the entry another command.
- The key is also the language id numaru sends to the server (`cpp`, `shellscript`, `csharp`), except for the TypeScript family, where the ending decides. Use the key of the text.
- numaru sends the options under `initialization` and answers configuration requests with nothing, so servers run with their defaults plus the project's own files (`pyrightconfig.json`, `.clangd`, `.luarc.json`, ...).
- Only PATH, HOME, LANG, LC_ALL, TMPDIR, TMP, TEMP, SystemRoot, USERPROFILE, GOPATH, GOROOT, RUSTUP_HOME and CARGO_HOME reach the server. Others go through `"command": "env", "args": ["JAVA_HOME=/path", "jdtls"]` on macOS and Linux, or a wrapper script on Windows.
- Slow servers (Java, Kotlin, Elixir, Haskell, Julia) need `codetools.timeoutMs` (10000 by default, at most 120000) and `codetools.diagnosticsWaitMs` (3000, at most 30000) raised; `--snippet` adds 60000 and 10000.

numaru does not let the agent write that file. Show the user the file path and the output of `--snippet`, merged with what the file already holds, and wait until they have saved it. When an entry changed that already ran in this session, the next session uses the new one.

## 4. Verify

```bash
node DIR/scripts/verify.mjs <path/to/file.ext>                    # --timeout=60000 --wait=10000 by default
node DIR/scripts/verify.mjs <file> --timeout=120000 --wait=30000  # slow servers
```

It picks the entry the way numaru does, starts the program with numaru's own client, opens the file and waits for its diagnostics. `OK` (exit 0): the server answered; the diagnostics follow. `FAIL` (exit 1): not installed (back to step 2), the settings would be refused, or the server failed; the text says which. `SKIP` (exit 3): no entry covers the ending (back to step 3). Exit 2: wrong call. Finish with `code_diagnostics` on the same file in the session; it asks to trust the folder before it starts a server.

## Scripts

| Script | Does |
|---|---|
| `DIR/scripts/detect.mjs` | Scans a folder (at most 50000 files; skips `node_modules`, `.git`, `dist`, `build`, `target`, `vendor`, virtual environments, caches) and reports per language as above |
| `DIR/scripts/verify.mjs` | One real round trip with the server numaru would start for a file |
| `DIR/scripts/servers.mjs` | The known server per language: key, program, arguments, endings, install command |

They need the Node that numaru needs (22.19 or later); nothing to install.

## Not for this

Writing code against the server, choosing linters or formatters that are no language server, and editor configuration outside numaru.
