# Bootstrap: layout, toolchain, Taskfile, CI

Everything a fresh Go project gets in its first minute. `scripts/new-project.mjs` produces all of
it (`node <skill>/scripts/new-project.mjs go <name> [options]`). This page explains what comes out
and why.

## Pinning the toolchain

A single module relies on the `go 1.26` line in `go.mod`; a monorepo uses `go.work`. Since Go
1.21 an older local `go` binary fetches the matching toolchain by itself. **You do not need
`.tool-versions`, `asdf` or `mise`** unless your team has standardised on one.

```bash
go version           # the version in go.mod or later
go env GOTOOLCHAIN   # expect "auto" or the pinned version
```

## Machine-wide CLI tools

These are installed once per machine with `go install`. That is a global install: if a tool is
missing, show the user the matching command and let them run it. Do not run it yourself.

```bash
go install github.com/go-task/task/v3/cmd/task@latest
go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.16.0
go install github.com/pressly/goose/v3/cmd/goose@latest
go install github.com/sqlc-dev/sqlc/cmd/sqlc@latest
go install go.uber.org/mock/mockgen@latest
go install go.uber.org/nilaway/cmd/nilaway@latest
go install golang.org/x/tools/cmd/goimports@latest
go install mvdan.cc/gofumpt@latest
```

Connect or protobuf projects also need:

```bash
go install connectrpc.com/connect/cmd/protoc-gen-connect-go@latest
go install github.com/bufbuild/buf/cmd/buf@latest
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
```

## Directory tree

```
billing/
├── AGENTS.md                  # facts about the project, written for agents
├── README.md
├── Taskfile.yml               # every action starts here
├── .golangci.yml              # from references/go/golangci-strict.md
├── .editorconfig
├── .gitignore
├── go.mod
├── go.sum
├── .github/workflows/ci.yml
├── cmd/
│   └── server/
│       └── main.go            # flags + cmd.Execute(), nothing else; 50 LOC max
├── internal/                  # the compiler blocks imports from other modules
│   ├── config/                # env-based settings (caarlos0/env)
│   │   └── config.go
│   ├── obs/                   # slog setup, otel, healthz
│   │   └── logger.go
│   ├── domain/                # smart-constructor types, parse-don't-validate
│   │   ├── invoice.go
│   │   └── money.go
│   ├── service/               # business rules; imports domain only
│   │   └── invoice_service.go
│   ├── store/                 # persistence; sqlc output lives here
│   │   ├── migrations/        # goose files
│   │   ├── queries/           # the *.sql input for sqlc
│   │   └── sqlc/              # generated, never edited by hand
│   └── api/                   # transport (gin or connect routing)
│       ├── server.go          # engine construction, route registration
│       ├── handlers/
│       │   ├── invoices.go
│       │   └── invoices_test.go
│       └── middleware/
│           ├── auth.go
│           ├── logging.go
│           └── request_id.go
├── proto/                     # *.proto sources (Connect/gRPC only)
│   └── service.proto
├── gen/                       # generated Connect and OpenAPI code
│   └── service/v1/
│       ├── service.pb.go
│       └── servicev1connect/
├── pkg/                       # public libraries, only when you publish
│   └── …
└── test/                      # shared helpers and fixtures for tests
```

Layout rules:

- `cmd/<binary>/main.go` stays at 50 LOC or less. Anything beyond that goes to `internal/cmd/`.
- `internal/` holds the business code. The Go compiler stops other modules from importing it.
- `pkg/` is only for code third parties should really import. Keep it empty until that is proven.
- **REJECT** `utils/`, `helpers/`, `common/` and `shared/`. Name each file after the concept it
  owns.
- One package per directory, one responsibility per package.

## `Taskfile.yml`: the single entry point

`go-task/task` replaces Make: YAML, cross-platform, quick.

```yaml
version: '3'

vars:
  BINARY: server
  PKG: ./cmd/server

tasks:
  default:
    deps: [fmt, lint, test]

  ci:
    desc: Run the CI pipeline on this machine
    deps: [fmt, lint, test, build]

  build:
    desc: Compile the binary
    cmds:
      - go build -trimpath -ldflags="-s -w" -o bin/{{.BINARY}} {{.PKG}}

  run:
    desc: Start the server locally
    deps: [build]
    cmds:
      - ./bin/{{.BINARY}}

  fmt:
    desc: Format every Go file
    cmds:
      - gofumpt -w .
      - goimports -w -local "$(go list -m)" .

  lint:
    desc: All linters
    cmds:
      - golangci-lint run --timeout 5m ./...
      - nilaway -include-pkgs "$(go list -m)/..." ./...

  test:
    desc: Tests under the race detector
    cmds:
      - go test -race -shuffle=on -count=1 ./...

  test-cover:
    desc: HTML coverage report
    cmds:
      - go test -race -shuffle=on -count=1 -coverprofile=coverage.out ./...
      - go tool cover -html=coverage.out -o coverage.html

  gen:
    desc: Every code generator
    cmds:
      - task: gen:sqlc
      - task: gen:mocks
      - task: gen:proto

  gen:mocks:
    cmds:
      - go generate ./...

  gen:proto:
    sources:
      - buf.gen.yaml
      - buf.yaml
      - proto/**/*.proto
    cmds:
      - buf generate

  gen:sqlc:
    sources:
      - internal/store/sqlc.yaml
      - internal/store/queries/*.sql
    generates:
      - internal/store/sqlc/*.go
    cmds:
      - sqlc generate

  migrate:down:
    cmds:
      - goose -dir ./internal/store/migrations postgres "$DATABASE_URL" down

  migrate:up:
    cmds:
      - goose -dir ./internal/store/migrations postgres "$DATABASE_URL" up
```

Plain `task` runs format, lint and test, in parallel where it can. `task ci` runs the whole
pipeline.

## `go.mod`

```go
module github.com/your-org/billing

go 1.26

require (
    github.com/caarlos0/env/v11 v11.2.2
    github.com/gin-gonic/gin v1.10.1
    github.com/go-playground/validator/v10 v10.22.1
    github.com/google/uuid v1.6.0
    github.com/jackc/pgx/v5 v5.7.6
    golang.org/x/sync v0.18.0
)
```

List direct dependencies only. `go mod tidy` adds the indirect ones.

## `.editorconfig`

```ini
root = true

[*]
charset = utf-8
end_of_line = lf
indent_size = 4
indent_style = tab
insert_final_newline = true
trim_trailing_whitespace = true

[*.{yml,yaml,json,md}]
indent_size = 2
indent_style = space
```

## `.gitignore`

```gitignore
# build and profiling output
bin/
*.test
*.prof
coverage.out
coverage.html

# keys and secrets
*.key
*.pem

# local environment
.env
.env.local

# editors
*.swp
.idea/
.vscode/
```

## CI with GitHub Actions

`.github/workflows/ci.yml`:

```yaml
name: ci
on:
  push:
    branches: [main]
  pull_request:

jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - uses: actions/setup-go@v7
        with:
          cache: true
          go-version-file: go.mod

      # Installs the linter and runs it with .golangci.yml.
      - name: Lint
        uses: golangci/golangci-lint-action@v10.0.0
        with:
          version: v2.16

      - name: Install format and nil tools
        run: |
          go install go.uber.org/nilaway/cmd/nilaway@latest
          go install mvdan.cc/gofumpt@latest

      # Any file gofumpt would rewrite fails the job.
      - name: Format check
        run: gofumpt -l . | (! grep .)

      # Advisory only, like in the Taskfile.
      - name: Nilaway
        run: nilaway -include-pkgs "$(go list -m)/..." ./... || true

      - name: Test
        run: go test -race -shuffle=on -count=1 ./...

      - name: Build
        run: go build -trimpath ./...
```

`go-version-file` takes the version from `go.mod`, so the two cannot drift apart. Keep the step order:
lint, format, nilaway, test, build.

## `AGENTS.md`

Each new project gets an `AGENTS.md` in its root. Write it for machines: short declarative lines,
no sales prose. For example:

```markdown
# AGENTS.md

HTTP service in Go that {does one thing}.

## Commands
- `task`: fmt, lint, test
- `task build`: writes ./bin/server
- `task gen`: regenerates sqlc, mocks, proto

## Architecture
- `cmd/server/main.go`: entrypoint, at most 50 LOC
- `internal/api/`: gin handlers and middleware
- `internal/domain/`: smart-constructor types, no I/O
- `internal/store/sqlc/`: generated, never edited by hand

## Conventions
- Logs go through `slog` only; no `log.*`, no `fmt.Println`
- Every public function takes `context.Context` first
- Wrap errors with `%w`; match with `errors.Is/As`
- At most 250 pure LOC per file; split before you grow it
```

`scripts/new-project.mjs` writes this file and fills in the project's own values.

## Sources

- Go modules reference: https://go.dev/ref/mod
- go-task: https://taskfile.dev
- golangci-lint v2: https://golangci-lint.run/docs/configuration/
- Official module layout guide: https://go.dev/doc/modules/layout (not
  `golang-standards/project-layout`, which is a community repo, not an official one)
