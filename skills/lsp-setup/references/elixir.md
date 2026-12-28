# Elixir

| | |
|---|---|
| Entry in `codetools.servers` | `elixir` (not a numaru default; the user adds it) |
| Program | `elixir-ls` |
| Endings | `.ex .exs` |

## Install

Erlang/OTP and Elixir must be present first; ElixirLS runs on them. The server is a release built from `https://github.com/elixir-lsp/elixir-ls`, and its launcher script `elixir-ls` has to be on PATH.

| OS | Command |
|---|---|
| macOS | `brew install elixir-ls` (brings the launcher), or build the release by hand |
| Linux | clone elixir-ls, then `mix deps.get && mix compile && mix elixir_ls.release2 -o release`, and add `release/` to PATH |
| Windows | build the release the same way and add the `release` folder to PATH; the launcher there is the `.bat` file |

These change the user's machine: run them only when the user agrees.

```bash
command -v elixir-ls
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json`. ElixirLS is slow to start, so raise the timings next to `servers` (`detect.mjs --snippet` writes the same values):

```json
{ "codetools": {
  "timeoutMs": 60000,
  "diagnosticsWaitMs": 10000,
  "servers": {
    "elixir": { "command": "elixir-ls", "args": [], "extensions": [".ex", ".exs"] }
  }
} }
```

`timeoutMs` (max 120000) covers every request, `initialize` too. `diagnosticsWaitMs` (max 30000) is how long `code_diagnostics` waits. numaru sends initialization options only when the entry has them under `initialization`; ElixirLS needs none for normal use and reads `mix.exs` itself. On Windows, use the absolute path of the `.bat` launcher as `command` if it is not found by name. After a change to an entry that already ran, start a new session.

## Other servers

| Program | Note |
|---|---|
| `lexical` | fast, newer server |
| `nextls --stdio` | Next LS from the elixir-tools project |

To use one, give the entry `elixir` that command (`"command": "nextls", "args": ["--stdio"]`). One server per ending; the first entry listing it wins.

## Problems

- Not found: `elixir-ls` was not on PATH when numaru started. Restart numaru with that folder on PATH, or use the absolute path.
- asdf: the launcher is a shim. After `asdf install`, run `asdf reshim elixir`, and keep the Erlang and Elixir versions equal to the ones the release was built with.
- Timeout on the first run: ElixirLS compiles the dependencies before it reports anything. On big projects raise `timeoutMs` up to 120000 and `diagnosticsWaitMs` up to 30000.
- Bytecode errors: the release was built with a different OTP or Elixir than the project uses. Rebuild it with the project's versions.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.ex --timeout=120000 --wait=30000
```

Then `code_diagnostics` on the same file in the session.
