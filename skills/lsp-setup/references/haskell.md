# Haskell

| | |
|---|---|
| Entry in `codetools.servers` | `haskell` (not a numaru default; the user adds it) |
| Program | `haskell-language-server-wrapper --lsp` |
| Endings | `.hs .lhs` |

The wrapper looks at the GHC version of the project and then runs the HLS build made for that version.

## Install

Everything goes through ghcup, which lives outside the project. These installs change the user's machine: run them only when the user agrees.

| OS | Get ghcup | Then |
|---|---|---|
| macOS | `brew install ghcup`, or the script from https://www.haskell.org/ghcup/ | `ghcup install hls` |
| Linux | the script from https://www.haskell.org/ghcup/ | `ghcup install hls` |
| Windows | the ghcup installer (PowerShell bootstrap) | `ghcup install hls` |

HLS also needs GHC and a build tool (Cabal, Stack or both). Install them before HLS:

```bash
ghcup install ghc
ghcup install cabal
command -v haskell-language-server-wrapper
```

ghcup puts its programs into its own bin folder. If that folder was not on PATH when numaru started, restart numaru, or give an absolute path as `command`.

## Settings

HLS is slow to start, so raise the timings next to `servers`. The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": {
  "timeoutMs": 60000,
  "diagnosticsWaitMs": 10000,
  "servers": {
    "haskell": { "command": "haskell-language-server-wrapper", "args": ["--lsp"], "extensions": [".hs", ".lhs"] }
  }
} }
```

`detect.mjs --snippet` adds these two timings by itself. numaru sends initialization options only when the entry has them under `initialization`; HLS does not need any. The project files it reads on its own still work: `hie.yaml` for the cradle and `.haskell-language-server` for plugins and formatters.

## Other servers

| Program | When |
|---|---|
| `ghcide` | the core engine of HLS run alone; HLS has mostly replaced it |
| `hlint` | lint checks only, not a server |
| `ormolu`, `fourmolu` | formatting only |

## Problems

- Not found: the ghcup bin folder was not on PATH when numaru started.
- The server stops at once or reports a GHC version error: this HLS does not support the GHC of the project. Install an HLS for that GHC with `ghcup install hls`, or move the project to a GHC that HLS supports.
- No cradle found: repositories with several packages often need a `hie.yaml`. `gen-hie > hie.yaml` writes one.
- Timeout on the first file: HLS builds the dependencies when it opens the first file. Raise the timings (up to 120000 and 30000) and run the check again.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.hs --timeout=120000 --wait=30000
```

Then `code_diagnostics` on the same file in the session.
