# Bash and other shells

| | |
|---|---|
| Entry in `codetools.servers` | `shellscript` (not a numaru default; the user adds it) |
| Program | `bash-language-server start` |
| Endings | `.sh .bash .zsh .ksh` |

The key is `shellscript` because numaru sends the key as the LSP language id.

## Install

The server is a Node package. Inside the project, the same on every OS:

```bash
npm install -D bash-language-server
```

numaru finds `node_modules/.bin/bash-language-server` once the folder is trusted. `npm install -g bash-language-server` works too but changes the user's machine: only with their consent.

The server's diagnostics come from `shellcheck`. Without it you get navigation and hover, but no findings. Installing it changes the machine, so ask first:

| OS | Command |
|---|---|
| macOS | `brew install shellcheck` |
| Linux | `apt install shellcheck` or `dnf install ShellCheck` |
| Windows | `scoop install shellcheck` |

```bash
command -v bash-language-server || ls node_modules/.bin/bash-language-server
command -v shellcheck
```

## Settings

The user adds this to `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "shellscript": { "command": "bash-language-server", "args": ["start"], "extensions": [".sh", ".bash", ".zsh", ".ksh"] }
} } }
```

The server looks for `shellcheck` on PATH. If it lives somewhere else, numaru does not pass `SHELLCHECK_PATH` on its own; on macOS and Linux set it through `env`:

```json
"shellscript": { "command": "env", "args": ["SHELLCHECK_PATH=/opt/bin/shellcheck", "bash-language-server", "start"], "extensions": [".sh", ".bash", ".zsh", ".ksh"] }
```

On Windows there is no such way; use a small wrapper script that sets the variable and starts the server, and give that script as `command`.

## Other servers

None as a server. `shellcheck` alone works as a linter without LSP, and `shfmt` formats scripts; both sit next to the server, they do not replace it.

## Problems

- Not found: the folder is not trusted yet, or a global install went to a folder that was not on PATH when numaru started (it is `$(npm prefix -g)/bin`).
- No diagnostics: `shellcheck` is missing or not on PATH. Install it, then start a new session.
- False findings in `.zsh` or `.ksh` files: shellcheck checks them as bash and can flag syntax that only that shell has.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.sh
```

Then `code_diagnostics` on the same file in the session.
