# One-liners and throwaway scripts

Scripts are written quickly but kept to production hygiene. A Go script gets the same strict
lints, the same type discipline and the same 250 LOC ceiling as the rest of the code. Only the
packaging changes: one `.go` file run with `go run`, not a full module.

Python has PEP 723 with `uv run`; Rust has `rust-script`. **Go needs nothing extra: `go run` is
enough.**

## Pattern 1: one file, `go run`

A single file in package `main`, run directly:

```go
//go:build ignore

// headcheck.go prints the status and content length of a URL.
//
// Usage:
//
//	go run headcheck.go <url>
package main

import (
    "fmt"
    "io"
    "log"
    "net/http"
    "os"
)

func main() {
    if len(os.Args) != 2 {
        log.Fatal("usage: go run headcheck.go <url>")
    }
    resp, err := http.Get(os.Args[1])
    if err != nil {
        log.Fatal(err)
    }
    defer resp.Body.Close()

    n, err := io.Copy(io.Discard, resp.Body)
    if err != nil {
        log.Fatal(err)
    }
    fmt.Printf("%s, %d bytes\n", resp.Status, n)
}
```

Run it with `go run headcheck.go https://example.com`.

`//go:build ignore` keeps the file out of `go build ./...`, because it is a script and not part
of the module. Leave the line out and every `.go` file in that package is compiled into your
binary.

## Pattern 2: a folder per script under `scripts/`

```
billing/
├── go.mod
├── internal/...
└── scripts/
    ├── backfill-totals/
    │   └── main.go        # go run ./scripts/backfill-totals
    ├── migrate/
    │   └── main.go
    └── seed/
        └── main.go
```

Each `scripts/<name>/main.go` is its own `main` package; run it as `go run ./scripts/seed/`. It
shares the parent module's dependencies, so there is no second `go.mod`.

Choose this pattern when:

- The script needs module dependencies (sqlc, pgx, your own `internal/` packages).
- You want editor support, type checking and test coverage.
- The script belongs to the project and runs in CI.

## Pattern 3: `go run` straight from the shell

```bash
go run -mod=mod <(cat <<'EOF'
package main
import "fmt"
func main() { fmt.Println("hello") }
EOF
)
```

Seldom needed, but handy for a quick terminal experiment. `<(...)` is process substitution;
`go run -mod=mod` reads the code from it.

## Hard rules, even for 30 lines

1. **Typed flags through `flag` or `pflag`.** Once there are more than 2 arguments, stop parsing
   `os.Args` strings.

   ```go
   var (
       maxBytes = flag.Int("limit", 100, "max bytes")
       target   = flag.String("url", "", "URL to fetch")
   )
   flag.Parse()
   if *target == "" {
       log.Fatal("--url required")
   }
   ```

2. **Pass a `context.Context`** wherever I/O happens.

   ```go
   ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
   defer stop()
   req, err := http.NewRequestWithContext(ctx, http.MethodGet, *target, nil)
   ```

3. **`log.Fatal` is acceptable in a script's `main()`** (programmer error or a fatal path), but
   **never in a function the script imports.** Library code returns errors.
4. **Wrap errors**, exactly as in production code:
   `if err != nil { return fmt.Errorf("fetch %s: %w", *target, err) }`.
5. **Release resources with `defer`.** Not "later".
6. **Use slog when the output must be machine-readable.** For one-off terminal output,
   `fmt.Println` is fine.
7. **Stay at or under 250 pure LOC.** Past that it is no longer a script; make it a subcommand of
   your CLI.

## Pattern 4: a tool with its own dependencies

Sometimes a script needs dependencies the parent module lacks. Two ways out:

### A: a tiny module of its own

```bash
mkdir /tmp/ledger-migrate && cd $_
go mod init scratch.local/ledger-migrate
go get github.com/pressly/goose/v3
cat > main.go <<'EOF'
package main
import ... // goose goes here
func main() { ... }
EOF
go run .
```

Run it, then remove `/tmp/ledger-migrate`. It is disposable.

### B: `gorun` (community tool)

`gorun` is installed globally with `go install github.com/erning/gorun@latest`. If it is
missing, tell the user that command; do not install it yourself.

```bash
cat > script.go <<'EOF'
//usr/bin/env gorun "$0" "$@"; exit
// /// go.mod
// module scratch
// go 1.23
// require github.com/spf13/cobra v1.8.0
// ///

package main
...
EOF
chmod +x script.go
./script.go
```

`gorun` reads the embedded `go.mod` block, builds a temporary module and runs the script. It is a
niche tool; use it only when you want the feel of an executable script.

## When a script has to become a CLI

Promote it to a real `cobra` tool (`references/go/cobra-stack.md`) once it needs any of:

- more than one subcommand
- state kept between runs
- help text longer than a paragraph
- repeated runs from CI

The line is blurry and your judgment counts, but **a 500-line "script" is not a script.**

## Antipatterns

| Wrong | Problem | Right |
|---|---|---|
| indexing `os.Args[1]` without checking the length | panics when the argument is missing | `flag.Parse()` plus explicit checks |
| `log.Fatal` in a function the script imports | kills the caller's process | return an error |
| `panic(err)` for failures you expect | same problem | `log.Fatal` in `main`, error returns elsewhere |
| no `defer resp.Body.Close()` "since it's only a script" | leaks a file descriptor | always close |
| one 800-LOC `main.go` "for simplicity" | harder to read than a proper CLI | move it to `cmd/<name>/` with subcommands |
| `// TODO: handle error` | production hygiene means production hygiene | handle it now, or document why it is ignored |

## Sources

- `go run`: https://pkg.go.dev/cmd/go#hdr-Compile_and_run_Go_program
- Build constraints (`//go:build`): https://pkg.go.dev/cmd/go#hdr-Build_constraints
- `signal.NotifyContext`: https://pkg.go.dev/os/signal#NotifyContext
- gorun: https://github.com/erning/gorun
