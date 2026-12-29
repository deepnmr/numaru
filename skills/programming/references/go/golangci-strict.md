# Strict `.golangci.yml` for golangci-lint v2

This file decides whether Go code is acceptable. Copy the config as it is. **Each linter is on
for a reason; read that reason before you turn one off.**

golangci-lint v2 uses a new schema with `version: "2"` at the top. No v1 config works with it:
`linters-settings` is now `linters.settings`, `issues.exclude-rules` is `linters.exclusions.rules`,
and gofumpt and goimports are formatters, not linters. `golangci-lint config verify` checks a file
against the schema; `golangci-lint migrate` converts an old one.

## The config

```yaml
version: "2"

run:
  modules-download-mode: readonly
  tests: true
  timeout: 5m

linters:
  default: none
  enable:
    # bugs: errors and nil
    - errcheck           # every unhandled error; no tolerance at all
    - errorlint          # %w when wrapping, errors.Is / errors.As instead of == and casts
    - nilerr             # returns nil right after seeing err != nil
    - nilnil             # (nil, nil) out of a (*T, error) function
    - recvcheck          # one type with both pointer and value receivers
    # bugs: general analysis
    - govet              # stdlib vet incl. shadow, fieldalignment, nilness
    - staticcheck        # the SA1* to SA9* checks, the standard Go correctness tool
    # bugs: resources and context
    - bodyclose          # http.Response.Body left open
    - contextcheck       # context.Background() handed to a ctx-taking call
    - fatcontext         # context.WithValue inside a loop keeps growing the chain
    - rowserrcheck       # sql.Rows.Err() never checked
    - sqlclosecheck      # sql.Rows or sql.Stmt left open
    # bugs: modern Go and tests
    - copyloopvar        # loop variable capture, now covered by Go 1.22 semantics
    - intrange           # prefer `for i := range N` (Go 1.22+) over the three-part loop
    - testifylint        # require/assert misuse, ObjectsAreEqual misuse
    - usetesting         # t.TempDir / t.Setenv instead of os.* inside tests

    # variants: Go has no compiler check for these
    - exhaustive         # every case of type switches and const enum groups

    # structure: size, complexity, dead code
    - dupl               # copy-pasted blocks
    - funlen             # function length: 90 lines, 60 statements
    - gocognit           # cognitive complexity per function, limit 25
    - gocyclo            # cyclomatic complexity per function, limit 15
    - lll                # lines over 120 columns
    - nestif             # nesting deeper than 4
    - revive             # golint successor; the chosen rules are listed below
    - unused             # dead vars, funcs, types

    # style: deliberately small so nobody argues about taste
    - dupword            # repeated words like "the the"
    - ineffassign        # values assigned and never read
    - misspell           # spelling in comments and strings
    - unconvert          # conversions that change nothing
    - unparam            # parameters nobody uses
    - whitespace         # stray leading or trailing blank lines

    # security
    - gosec              # scanner keyed to CWE classes

    # logging
    - sloglint           # structured slog only, attr form, no slog.Any()

    # speed
    - makezero           # make([]T, n) with n > 0 followed by append, the classic slip
    - perfsprint         # fmt.Sprintf where strconv would do
    - prealloc           # slices whose length is known up front

  settings:
    errcheck:
      check-blank: true           # assigning an error to _ counts as a finding
      check-type-assertions: true

    errorlint:
      asserts: true               # use errors.As, never assert on an error's type
      comparison: true            # use errors.Is, never ==
      errorf: true                # fmt.Errorf must wrap with %w

    exhaustive:
      check:
        - switch
        - mapliteral
        - typeswitch
      default-signifies-exhaustive: false

    funlen:
      ignore-comments: true
      lines: 90
      statements: 60

    gocognit:
      min-complexity: 25

    gocyclo:
      min-complexity: 15

    gosec:
      excludes:
        - G104    # errcheck and errorlint already cover unchecked errors
        - G304    # path from input: far too noisy for CLI tools

    govet:
      enable-all: true
      settings:
        # fieldalignment comes with enable-all and flags struct layouts that waste memory.
        # Only boundary types whose JSON tag order keeps OpenAPI docs stable may
        # opt out, per file, via //nolint:govet.
        shadow:
          strict: true

    lll:
      line-length: 120
      tab-width: 4

    nestif:
      min-complexity: 4

    perfsprint:
      bool-format: true
      error-format: true
      integer-format: true
      string-format: true

    revive:
      severity: warning
      rules:
        - name: error-naming
        - name: error-return
        - name: errorf            # fmt.Errorf, not errors.New(fmt.Sprintf(...))
        - name: exported
        - name: if-return
        - name: indent-error-flow
        - name: package-comments
        - name: range-val-in-closure
        - name: redefines-builtin-id
        - name: superfluous-else
        - name: unhandled-error
          arguments:
            - "fmt.Print.*"
            - "fmt.Fprint.*"
        - name: var-naming

    sloglint:
      attr-only: true             # only the slog.String(...) style
      context: scope              # *Context variants whenever a ctx is visible
      key-naming-case: snake
      kv-only: false
      no-global: all              # no package-level slog.Info; log through a logger value
      no-mixed-args: true         # one call uses one style, attrs or key-values
      no-raw-keys: true           # keys go through slog.String("key", ...), not bare pairs
      static-msg: true            # message is a literal, never fmt.Sprintf output

    testifylint:
      enable-all: true
      disable:
        - require-error           # table-driven loops use assert.Error on purpose

  exclusions:
    generated: lax              # skips files with a "Code generated" line: protobuf, connect, sqlc
    rules:
      # test files get more room
      - path: _test\.go$
        linters:
          - dupl
          - funlen
          - gosec
          - lll

formatters:
  enable:
    - gofumpt            # gofmt with stricter rules
    - goimports          # import groups and the local prefix
  settings:
    goimports:
      local-prefixes:
        - github.com/your-org

issues:
  max-issues-per-linter: 0
  max-same-issues: 0
```

## Why each linter stays on

| Linter | Finds | Why it is not negotiable |
|---|---|---|
| `errcheck` with `check-blank: true` | `_ = err`, dropped errors from `Close()`, `Write()`, `json.Marshal()` | Ignoring errors silently is the biggest Go bug class. With blank assignment banned, every call site needs a decision. |
| `errorlint` | `err == io.EOF` where `errors.Is(err, io.EOF)` belongs; `fmt.Errorf` without `%w` | Once middleware wraps an error, `==` stops matching without a sound. `errors.Is/As` is the only safe form. |
| `nilerr` / `nilnil` | `return nil` after `err != nil`; `return nil, nil` from `(*T, error)` | Typical AI-written bugs, caught mechanically. |
| `bodyclose` | a missing `defer resp.Body.Close()` | The most frequent Go memory leak. |
| `contextcheck` | `ctx := context.Background()` in a function that already got a `ctx` | Cuts cancellation, which is the whole job of a context. |
| `exhaustive` | a `switch x.(type)` that skips a sealed-interface variant | **The weakest point of Go's types.** Nothing gets closer to exhaustiveness enforced by a compiler. |
| `sloglint` | global `slog.Info(...)`, typed attrs mixed with `Any` | Without it, structured logs quietly decay into concatenated strings. |
| `govet/shadow` (strict) | an inner `err := ...` that hides the outer `err` | The real error disappears from the outer scope. Very common. |
| `govet/fieldalignment` | struct field order that wastes memory | A cheap correctness hint. Turn it off per file only where JSON tag order matters for OpenAPI. |
| `copyloopvar` and `intrange` | pre-1.22 loop variable capture; `for i := 0; i < N; i++` | The language moved on; the linters make code follow. |
| `usetesting` | `os.Setenv` / `os.Mkdir` in tests rather than `t.Setenv` / `t.TempDir` | Keeps tests isolated from each other. |
| `gocognit` / `gocyclo` / `funlen` | functions above the complexity limits | A direct architecture signal: the 250 LOC file ceiling, applied per function. |
| `gosec` | CWE patterns such as SQL injection, weak crypto, path traversal | Production code has to pass it. |
| `testifylint` | `assert.Equal` where `require.Equal` was intended; `ObjectsAreEqual` misuse | Subtle bugs in the tests themselves. |
| `perfsprint` | `fmt.Sprintf("%d", n)` where `strconv.Itoa(n)` fits | 5 to 10 times faster in tight loops; the lint flags the lazy version. |

## Rules for `nolint`

`//nolint:linter1,linter2 // <reason>` is allowed under **two hard rules**:

1. **Name one linter per directive.** `//nolint:all` is banned, and so is leaving out the name.
2. **Give a reason after `//`.** Fine: "Generated code", "false positive — protobuf imports",
   "OpenAPI field order". Not fine: "Ignore".

The skill rejects any `//nolint` that lacks a reason. `revive` does the same once its `nolint`
rule is on.

## The CI gate

```bash
gofumpt -l . | (! grep .)                       # formatting
golangci-lint run --timeout 5m ./...            # the whole config above
go vet -vettool=$(which fieldalignment) ./...   # extra pass, govet also runs it
nilaway ./...                                   # static nil-dereference analysis
go test -race -shuffle=on -count=1 ./...        # data races and order dependence
```

If any step exits non-zero, the change does not ship.

## Sources

- golangci-lint v2 configuration: https://golangci-lint.run/docs/configuration/
- staticcheck checks: https://staticcheck.dev/docs/checks
- sloglint: https://github.com/go-simpler/sloglint
- exhaustive: https://github.com/nishanths/exhaustive
- nilaway: https://github.com/uber-go/nilaway
