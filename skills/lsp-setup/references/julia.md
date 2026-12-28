# Julia

| | |
|---|---|
| Entry in `codetools.servers` | `julia` (not a numaru default; the user adds it) |
| Program | `julia --startup-file=no --history-file=no -e "using LanguageServer; runserver()"` |
| Endings | `.jl` |

There is no separate server program. `julia` itself is the command, and the `-e` code starts LanguageServer.jl.

## Install

First Julia, best through juliaup. These installs are outside the project and change the user's machine: run them only when the user agrees.

| OS | Command |
|---|---|
| macOS | `brew install juliaup && juliaup add release` |
| Linux | `curl -fsSL https://install.julialang.org \| sh` (gives juliaup) |
| Windows | `winget install julia -s msstore` (gives juliaup) |

Then the `LanguageServer` package. A shared environment named `@lsp` keeps it apart from any one project:

```bash
julia --project=@lsp -e 'using Pkg; Pkg.add("LanguageServer")'
command -v julia
```

Adding it to the default environment (`julia -e 'using Pkg; Pkg.add("LanguageServer")'`) works too.

## Settings

Julia is slow on the first start, so raise the timings next to `servers`. The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file). This form is right when `LanguageServer` is in the default environment:

```json
{ "codetools": {
  "timeoutMs": 60000,
  "diagnosticsWaitMs": 10000,
  "servers": {
    "julia": { "command": "julia", "args": ["--startup-file=no", "--history-file=no", "-e", "using LanguageServer; runserver()"], "extensions": [".jl"] }
  }
} }
```

For the `@lsp` environment the server needs `JULIA_PROJECT=@lsp`. numaru does not pass that variable to servers, so on macOS and Linux put it in front through `env`:

```json
"julia": { "command": "env", "args": ["JULIA_PROJECT=@lsp", "julia", "--startup-file=no", "--history-file=no", "-e", "using LanguageServer; runserver()"], "extensions": [".jl"] }
```

`JULIA_DEPOT_PATH` works the same way. On Windows there is no `env`: use a small wrapper script that sets the variable and starts julia, and give the script as `command`. numaru sends initialization options only when the entry has them under `initialization`; the server does not need any.

## Other servers

None. The Julia extension for VS Code ships this same LanguageServer.jl.

## Problems

- Not found: `julia` was not on PATH when numaru started (there is no `julials` program to look for). Restart numaru after the juliaup install.
- Timeout on the first start: LanguageServer.jl compiles itself first, which can take minutes and prints nothing. Raise the timings (up to 120000 and 30000) and try again; later starts are quick.
- "Package LanguageServer not found": the package is not in the environment the server runs in. Add it to `@lsp` and set `JULIA_PROJECT=@lsp` with `env` as shown.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.jl --timeout=120000 --wait=30000
```

Then `code_diagnostics` on the same file in the session.
