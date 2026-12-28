# Rust

| | |
|---|---|
| Entry in `codetools.servers` | `rust` (numaru has it by default) |
| Program | `rust-analyzer` |
| Endings | `.rs` |

## Install

Use rustup, on macOS, Linux and Windows alike:

```bash
rustup component add rust-analyzer rust-src
```

The rustup component follows the toolchain of the project, which is why it is the best choice. `rust-src` holds the sources of the standard library; without it rust-analyzer cannot index `std`. On macOS `brew install rust-analyzer` also works. Both change the user's machine: run them only when the user agrees.

rustup places its proxies in `~/.cargo/bin`. That folder must be on PATH when numaru starts. numaru passes RUSTUP_HOME and CARGO_HOME on to the server.

```bash
command -v rust-analyzer && rust-analyzer --version
```

## Settings

Nothing is needed: numaru's entry already runs `rust-analyzer` for `.rs`. To change it, the user puts the whole entry into `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "rust": { "command": "rust-analyzer", "args": [], "extensions": [".rs"] }
} } }
```

rust-analyzer gets its options, such as `check.command = "clippy"`, over LSP. numaru sends no initialization options and answers configuration requests with the defaults, so the check stays `cargo check`. For clippy findings run `cargo clippy` as a command. Newer rust-analyzer versions also read a `rust-analyzer.toml` in the project; whether a given option works there depends on the version.

## Other servers

There is none. rust-analyzer is the official Rust language server.

## Problems

- Not found: `~/.cargo/bin` was not on PATH when numaru started.
- "Unknown binary rust-analyzer" from rustup: the proxy exists but the component is missing. Run `rustup component add rust-analyzer`.
- The server quits while it loads the standard library: the `rust-src` component is broken. Install it again:

  ```bash
  rustup component remove rust-src
  rustup component add rust-src
  ```

- No proc macros or build scripts: rust-analyzer uses the same toolchain as cargo. Make sure `cargo check` passes in the project.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.rs
```

Then `code_diagnostics` on the same file in the session.
