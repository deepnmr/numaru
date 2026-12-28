# Go

| | |
|---|---|
| Entry in `codetools.servers` | `go` (numaru has it by default) |
| Program | `gopls` |
| Endings | `.go` |

## Install

gopls needs the Go toolchain. The command is the same on macOS, Linux and Windows:

```bash
go install golang.org/x/tools/gopls@latest
```

On macOS `brew install gopls` is another way. Both change the user's machine, so run them only when the user agrees. `go install` puts the program into `$GOPATH/bin`, which is `~/go/bin` unless GOPATH is set. That folder has to be on PATH before numaru starts; otherwise restart numaru after adding it, or give the absolute path as `command`.

```bash
export PATH="$PATH:$(go env GOPATH)/bin"
command -v gopls
```

## Settings

Nothing is needed: numaru's entry already runs `gopls` for `.go`. Only to change it, the user writes the whole entry into `~/.numaru/agent/layer-data/numaru/settings.json`, for example with an absolute path:

```json
{ "codetools": { "servers": {
  "go": { "command": "/home/me/go/bin/gopls", "args": [], "extensions": [".go"] }
} } }
```

gopls takes its options (extra analyses, `staticcheck`) only over LSP. numaru sends no initialization options and answers configuration requests with the defaults, so these cannot be turned on from numaru. Run the tools as commands instead: `go vet ./...`, or `staticcheck ./...` when it is installed. numaru passes GOPATH and GOROOT on to gopls.

## Other servers

There is none worth using. gopls is the official Go language server and the only one in common use.

## Problems

- Not found: `$(go env GOPATH)/bin` was not on PATH when numaru started.
- No diagnostics, or "no required module": gopls works best from the folder that holds `go.mod`. Start numaru there. Outside a module it can do little. Unresolved dependencies: run `go mod tidy`.
- Odd errors after a Go upgrade: gopls was built with the old toolchain. Run `go install golang.org/x/tools/gopls@latest` again.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.go
```

Then `code_diagnostics` on the same file in the session.
