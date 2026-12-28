# Go

Production Go, 2026. Dull code, strict tooling, conventions that make bad states unbuildable.

## Why this skill leans on tooling

Go's type system has gaps that Python, TypeScript and Rust do not:

| Missing feature | What Go offers instead |
|---|---|
| Sum types | `interface{}` plus a type switch |
| Compiler exhaustiveness | only the `exhaustive` linter |
| `Option<T>` | `nil`, with the old trap of nil interface versus nil concrete value |
| `Result<T, E>` | the `(T, error)` pair; nothing forces the caller to unwrap it |
| Strict newtypes | `type OrderID string` still accepts a careless literal conversion |

Those gaps are why this skill exists. The linters stand in for the type checker, code patterns
for the type system. `golangci-lint v2` with `references/go/golangci-strict.md` counts as much as
`tsc --strict` or `basedpyright`; `nilaway` and `go test -race` count as much as Miri.

### Five rules that are not up for debate

1. **Parse at the edge, never validate inside.** HTTP, RPC, CLI and config input becomes a domain
   struct, and that struct can only be built by a `New*(...)` smart constructor. Inside the
   domain nothing is checked again. See `references/go/data-modeling.md`.
2. **Return `(T, error)`.** Library code never panics. A bare `_ = err` is never allowed. Wrap
   with `%w`, test with `errors.Is` / `errors.As`. Any error a caller may branch on is a typed
   struct. See `references/go/error-handling.md`.
3. **Model variants as sealed interfaces.** An unexported marker method closes the set, a
   `type switch` dispatches it, and the `exhaustive` linter checks that every case is handled.
   See `references/go/type-patterns.md`.
4. **`context.Context` comes first in every signature.** No exceptions. Leaf functions never call
   `context.Background()`. Every goroutine stops when its context is cancelled. Domain code
   never calls `time.Now()`; it receives a clock. See `references/go/concurrency.md`.
5. **Generate code for external contracts.** `sqlc` for the database, `oapi-codegen` for OpenAPI
   servers and clients, `protoc-gen-go` plus `protoc-gen-connect-go` for RPC. Writing the
   marshalling by hand is a step backwards. See `references/go/sqlc-pgx.md` and
   `references/go/grpc-connect.md`.

## Toolchain choices

| Job | Pick | Not allowed |
|---|---|---|
| Go version | **1.23+** (range-over-func, the `iter` package, stable slog) | anything below 1.22 |
| Modules | Go modules, plus `go work` in a monorepo | dep, GOPATH layouts |
| Formatting | **`gofumpt`** (a stricter gofmt) and `goimports -local <module>` | plain `gofmt` |
| Linting | **`golangci-lint v2`** with the bundle from `references/go/golangci-strict.md` | `go vet` alone |
| Nil analysis | **`nilaway`** (Uber, stable since 2024) in CI | hoping |
| Vet extras | `go vet` with `fieldalignment` and `shadow` | "the tests will catch it" |
| Tests | `go test -race -shuffle=on -count=1` | cached `-count`, no race detector |
| Goroutine leaks | `go.uber.org/goleak` wired into `TestMain` | "looks fine to me" |
| Mocks | `go.uber.org/mock` (the gomock successor) | hand-written stubs |
| Database | `sqlc` with `jackc/pgx/v5` | `database/sql` with `gorm` |
| HTTP framework | **`gin-gonic/gin`** (the de facto choice, about 48% of Go API repos); `go-chi/chi` when you want minimal; `connectrpc/connect-go` for RPC | `echo` (smaller ecosystem), `fiber` (built on fasthttp, not stdlib), `gorilla/mux` (maintenance mode) |
| RPC | **`connectrpc/connect-go`**: speaks gRPC, works over HTTP/1.1, works from browsers | raw `grpc-go`, unless you need a bidi streaming feature Connect does not have |
| Validation | `go-playground/validator/v10` at the HTTP edge, `bufbuild/protovalidate-go` for proto, smart constructors in the domain | hand-rolled chains like `if len(s) == 0` |
| Config | `caarlos0/env/v11` (env vars via struct tags) | `viper`, unless you truly merge file, env and flags |
| Logging | **`log/slog`** (stdlib since Go 1.21) | logrus, zap, zerolog (all superseded) |
| CLI | `spf13/cobra` | parsing `os.Args` by hand once there are more than 2 flags |
| TUI | `charm.land/bubbletea/v2` with `bubbles/v2` and `lipgloss/v2`; CJK and IME details in `references/go/bubbletea-v2.md` | bubbletea v1 when IME input matters |

One CI command decides whether a change passes:

```bash
gofumpt -l . && \
  golangci-lint run ./... && \
  nilaway ./... && \
  go test -race -shuffle=on -count=1 ./...
```

Any failing step means the change is unfinished. Period. A clean run of this bundle really is
clean; `references/go/golangci-strict.md` explains each linter and the narrow `nolint:` policy.

## Load on demand

Before writing code, read the matching file with `read`.

| Topic | File | What it covers |
|---|---|---|
| Overview | `references/go/README.md` | this page: the rules, the toolchain table, the CI gate |
| Library picks | `references/go/libraries.md` | the full dependency decision tree with snippets and the vetting checklist |
| Strict lint config | `references/go/golangci-strict.md` | the canonical `.golangci.yml`, the reason for every linter, `nolint` policy |
| New project | `references/go/bootstrap.md` | running `scripts/new-project.mjs go`, layout (`cmd/`, `internal/`, `pkg/`), Taskfile, CI |
| Types | `references/go/type-patterns.md` | named types as brands, smart constructors with unexported fields, sealed interfaces as sum types, generics |
| Data | `references/go/data-modeling.md` | the three validation layers, enums, nullable fields, boundary unions |
| Errors | `references/go/error-handling.md` | sentinels versus typed structs, `errors.Is/As`, `%w`, no panics in libraries, the `errorlint` rules |
| Concurrency | `references/go/concurrency.md` | `context.Context` discipline, `errgroup`, `sync.OnceValue`, `goleak`, `-race`, when to use channels |
| HTTP backend | `references/go/backend-stack.md` | a `gin` server skeleton, middleware order, SSE and streaming via `http.Flusher`, slog logging, graceful shutdown; taken from the CLIProxyAPI code base (a real proxy for OpenAI, Gemini and Claude APIs) |
| RPC | `references/go/grpc-connect.md` | Connect versus grpc-go, the codegen pipeline, protovalidate, streaming |
| Database | `references/go/sqlc-pgx.md` | SQL checked at compile time with sqlc, a pgx pool, goose migrations, testcontainers in CI |
| CLI | `references/go/cobra-stack.md` | cobra layout, slog wiring, shutdown on signals, fang-style coloured help |
| TUI | `references/go/bubbletea-v2.md` | the v2 model, `SetVirtualCursor(false)` with `tea.View{Cursor}` for CJK IME, why v1 broke Korean, Japanese and Chinese input |
| Testing | `references/go/testing.md` | table-driven tests, `require` versus `assert`, `autogold` snapshots, `gopter` property tests, `testcontainers`, `goleak` |
| Scripts | `references/go/one-liners.md` | `go run` scripts guarded by `//go:build ignore`, `gorun`-style execution |

## File size: 250 pure LOC at most

As in Python, Rust and TypeScript: a `.go` file over 250 pure lines (not blank, not comment) is
broken architecture. Go favours many small files per package, so the limit fits even better
here. Split by responsibility; one cohesive type and its methods per file.

`cmd/server/main.go` is the usual offender. `main.go` only hands `os.Args` to `cmd.Execute()`;
everything else lives in `internal/`.

## Working in a project that is not strict

Editing a `.go` file that ignores these rules: write new code strictly, do not refactor the old
code in the same change. Branch-wide cleanup goes through the `remove-ai-slops` skill.

## When this applies

Apply these rules whenever you create or edit a `.go` file, `go.mod`, `go.sum`, `.golangci.yml`,
`Taskfile.yml`, or a codegen input (`*.proto`, `*.sql` beside `sqlc.yaml`, `openapi.yaml` beside
`oapi-codegen.yaml`). Throwaway scripts are no exception; `//go:build ignore` with `go run` gives
production hygiene at script speed.

Read the references before writing code; re-read them when the output drifts. The post-write
architecture review loop (`references/review-loop.md`) is mandatory.
