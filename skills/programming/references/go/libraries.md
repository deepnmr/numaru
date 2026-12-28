# Go library defaults (2026)

The stack this skill uses in production. Each pick comes with a one-line reason and a short
snippet, so the agent does not have to rediscover each library's idioms.

Go differs from Python, Rust and TypeScript here: there are fewer "best" libraries and more
"boring" ones. The standard library wins by default. Leave it only for the reasons given below.

## HTTP framework: `gin` by default, `chi` for minimal, `net/http` for zero deps

Market share in 2026 (Go Developer Survey 2024 plus crawls of new repos): `gin` about 48% of new
Go API projects, `gorilla/mux` about 17% (in maintenance), `echo` about 16%, `fiber` about 11%.
Gin is not technically better. It is the pick because:

1. It has the largest ecosystem: middleware, examples, Stack Overflow answers.
2. `references/go/backend-stack.md` is distilled from CLIProxyAPI, which runs gin in production
   to proxy OpenAI, Gemini and Claude, with SSE streaming and WebSocket upgrades. Real code, not
   a demo.
3. `gin.Context` is the nearest Go thing to a framework-sanctioned request-scoped object, which
   keeps middleware composition simple.

```go
import "github.com/gin-gonic/gin"

func main() {
    engine := gin.New()
    engine.Use(gin.Recovery(), middleware.RequestLogger(), middleware.RequestID())
    engine.GET("/healthz", func(c *gin.Context) { c.JSON(200, gin.H{"ok": true}) })
    _ = engine.Run(":8080")
}
```

| Pick | When |
|---|---|
| `chi` | You want handlers compatible with `net/http` (you will, sooner or later; chi sits closer to stdlib), or the service is small and gin's binding helpers add nothing. |
| `net/http` | Under 10 routes and no auth complexity. The method+path patterns of the Go 1.22 `ServeMux` removed about 80% of the old reasons for a framework. |

Banned: `gorilla/mux` (in maintenance in practice), `fiber` (built on `fasthttp`, which is
**not compatible with stdlib**, so the middleware world splits), `echo` (smaller ecosystem than
gin, no real gain today).

Layout, middleware order, SSE, graceful shutdown and logging: `references/go/backend-stack.md`.

## RPC: `connectrpc/connect-go`

Connect is the default RPC layer. Choose raw grpc-go only with a measured reason.

- On the wire it is gRPC-compatible, and it also speaks HTTP/1.1, HTTP/2 and the Connect
  protocol. A single server serves gRPC, gRPC-Web and Connect-Web clients (browsers included).
- Debugging needs no `grpcurl`; `curl -H "Content-Type: application/json" -d ...` is enough.
- Streaming, interceptors, deadlines and errors are built in.
- The Buf toolchain (`buf generate`, `buf lint`, `buf breaking`) is far more pleasant than
  `protoc`.

```go
// serving side
routes := http.NewServeMux()
routes.Handle(invoicev1connect.NewInvoiceServiceHandler(&invoiceService{}))
_ = http.ListenAndServe(":8080", h2c.NewHandler(routes, &http2.Server{}))

// calling side
invoices := invoicev1connect.NewInvoiceServiceClient(http.DefaultClient, "http://localhost:8080")
reply, err := invoices.Issue(ctx, connect.NewRequest(&invoicev1.IssueRequest{OrderId: "o-17"}))
```

Raw `grpc-go` is justified only when you need server streaming from several services behind one
gRPC mux, or you integrate with a strict gRPC-only environment (Envoy with gRPC reflection, Istio
strict gRPC). Details: `references/go/grpc-connect.md`.

## Database: `pgx/v5`, `sqlc`, `goose`

```bash
go get github.com/jackc/pgx/v5
go install github.com/sqlc-dev/sqlc/cmd/sqlc@latest
go install github.com/pressly/goose/v3/cmd/goose@latest
```

The two `go install` lines are global installs. If the tools are missing, give the user these
commands; do not run them yourself.

- **`pgx/v5`** beats `database/sql` with `lib/pq` on speed, type safety and PostgreSQL coverage.
  Pool through `pgxpool`. Do not run pgx in `database/sql` driver mode: batch, COPY and
  listen/notify are lost.
- **`sqlc`** turns `.sql` files into typed Go. Hand-written SQL plus hand-written struct mapping
  is the top source of subtle database bugs; sqlc removes that whole class.
- **`goose`** handles migrations: small, CLI first, no global state.

Banned: `gorm` (active record, slow, runtime reflection on hot paths, invites N+1 queries), with no
exception. Also banned: `ent` (a heavy, opinionated graph layer), unless you really want a
graph-shaped data model. See
`references/go/sqlc-pgx.md`.

## Validation: three layers, three tools

Go has no Pydantic or Zod, and it **does not need one**, as long as all three layers are wired:

| Layer | Tool | Pattern |
|---|---|---|
| HTTP edge (gin, chi, net/http) | `go-playground/validator/v10` struct tags | `binding:"required,email,min=3"` |
| RPC edge (protobuf) | `bufbuild/protovalidate-go` | `(buf.validate.field).string.min_len = 3` in the `.proto` |
| Domain core | **smart constructor with unexported fields** | `NewEmail(s) (Email, error)` returns a value nobody outside can set |

```go
// wire type at the HTTP edge
type PlaceOrderBody struct {
    Contact string `json:"contact" binding:"required,email"`
    Sku     string `json:"sku" binding:"required,alphanum,min=3,max=32"`
}

// domain type: holding an Email proves it was valid
type Email struct{ raw string }

func (e Email) String() string { return e.raw }

func NewEmail(input string) (Email, error) {
    if !emailPattern.MatchString(input) {
        return Email{}, ErrInvalidEmail
    }
    return Email{raw: strings.ToLower(input)}, nil
}
```

Raw input is parsed into the domain type **exactly once**, at the edge. The domain never
validates again because the types already prove it. That is parse-don't-validate in Go terms.
Full pattern: `references/go/data-modeling.md`.

## Logging: `log/slog`

```go
import "log/slog"

handler := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{AddSource: true, Level: slog.LevelInfo})
slog.SetDefault(slog.New(handler))

slog.InfoContext(ctx, "invoice issued",
    slog.Duration("elapsed", took),
    slog.Int("status", 200),
    slog.String("path", r.URL.Path),
)
```

- Part of stdlib since 1.21 and stable since 1.23. For structured output it is about as fast as
  zerolog and much faster than logrus.
- Every major exporter (OpenTelemetry, Datadog, Honeycomb) implements `slog.Handler`.
- New code must not use `logrus`, `zap` or `zerolog`. They are not bad, just superseded. Existing
  projects keep what they have; new files use slog.

The `sloglint` linter in `references/go/golangci-strict.md` enforces the attr style
(`slog.String(...)` rather than `slog.Any(...)`).

## CLI: `cobra` with `pflag` and slog

```bash
go install github.com/spf13/cobra-cli@latest
cobra-cli init mytool
cobra-cli add server
```

`cobra-cli` is a global install: tell the user the first command if it is missing.

Cobra is the de facto Go CLI framework; Kubernetes, the Docker CLI, Helm and the GitHub CLI all
use it. Its partner `viper` (merging config file, env and flags) is **optional**. For env-only
12-factor config prefer `caarlos0/env/v11`; use viper only when file-based config is truly
needed. See `references/go/cobra-stack.md`.

## TUI: `bubbletea v2`, `bubbles v2`, `lipgloss v2`

Use the **v2 RC** (`charm.land/bubbletea/v2`), not v1. v2 brings:

- `tea.View{Cursor: *tea.Cursor, ...}` to place the real cursor.
- `SetVirtualCursor(false)` on textareas, so the terminal owns the cursor. That is **required**
  for CJK IME: Korean Hangul composition, Japanese kana to kanji conversion, Chinese pinyin
  lookup.
- Fine-grained mouse events (`MouseClickMsg`, `MouseMotionMsg`, `MouseReleaseMsg`) in place of
  v1's single `MouseMsg`.

This is not taste. v1 cannot place the IME candidate window: Korean input always lands two cells
left of the caret. **A v1 TUI that takes text input is broken for CJK users.** The IME-correct
skeleton is in `references/go/bubbletea-v2.md`.

## HTTP client: stdlib plus `hashicorp/go-retryablehttp`

Start from `net/http.Client` with a tuned `http.Transport`. In 2026 the stdlib client is
**already excellent**: HTTP/2 by default, pooled connections, and sane timeouts once you set them.

```go
transport := &http.Transport{
    DisableCompression:  false,
    ForceAttemptHTTP2:   true,
    IdleConnTimeout:     90 * time.Second,
    MaxIdleConns:        200,
    MaxIdleConnsPerHost: 40,
}
httpClient := &http.Client{Transport: transport, Timeout: 30 * time.Second}
```

For retries and backoff, wrap it with `github.com/hashicorp/go-retryablehttp`: small and focused.

Banned: `resty` (too much magic, hides headers, nudges toward bad defaults). `req` is acceptable
but adds dependency surface for little gain over stdlib plus the retry wrapper.

## JSON: stdlib first, `goccy/go-json` for speed, `bytedance/sonic` for extreme speed

`encoding/json` got much better from Go 1.21 on. **Use it.**

Switch to `goccy/go-json` (about 3x faster) only after measuring a hot-path bottleneck. It has
the same API:

```go
import json "github.com/goccy/go-json" // drop-in swap
```

`bytedance/sonic` (about 5x faster, amd64/arm64 only) suits production proxies that traverse
thousands of JSON requests per second. CLIProxyAPI takes a different route: `tidwall/gjson` and
`tidwall/sjson` **edit parts of the tree without unmarshalling all of it**, which pays off when
transforming large payloads. See `references/go/backend-stack.md`.

## Concurrency primitives: stdlib and `x/sync`

| Need | Use |
|---|---|
| Group of goroutines that propagates errors | `golang.org/x/sync/errgroup` |
| Semaphore | `golang.org/x/sync/semaphore` |
| Collapse duplicate calls | `golang.org/x/sync/singleflight` |
| Lazy initialisation | **`sync.OnceValue` / `sync.OnceFunc`** (Go 1.21+, replaces `sync.Once` for typed values) |
| Atomic counter | `atomic.Int64` (typed atomics, Go 1.19+; not the old function style) |
| Fan-out over channels | `chan T`, with `errgroup` handling shutdown |

The `x/sync` packages are stdlib quality, just outside `std`. Discipline:
`references/go/concurrency.md`.

## Time: stdlib, plus `benbjohnson/clock` in tests

```go
type Clock interface{ Now() time.Time }

var systemClock Clock = wallClock{} // production

mock := clock.NewMock() // tests
mock.Set(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
```

**Domain code never calls `time.Now()` directly.** It gets a `Clock`. Tests turn deterministic and
`time.Sleep` flakes go away.

## IDs: `google/uuid` (v4/v7) or `rs/xid`

```go
import "github.com/google/uuid"

orderID := uuid.Must(uuid.NewV7()) // 128-bit, ordered by creation time
```

UUID v7 is today's default: sortable like v6, random like v4. Pick v4 only if exposing the
creation time is a privacy risk. For short, URL-safe, sortable IDs (about 12 bytes, the
Kubernetes style) use `rs/xid`.

## Crypto: stdlib, plus `alecthomas/argon2id` for passwords

Use `crypto/*` for everything else. For passwords, **argon2id is the 2026 standard**. bcrypt is
acceptable, but OWASP has recommended argon2 since 2023.

```go
import "github.com/alecthomas/argon2id"

digest, err := argon2id.CreateHash(plaintext, argon2id.DefaultParams)
```

## Data: `apache/arrow-go/v18`, `marcboeker/go-duckdb`, `gonum`

Same stance as the Python side's "never pandas":

| Need | Use |
|---|---|
| Tables from CSV, Parquet, JSON | the DuckDB Go bindings, with zero-copy Arrow |
| In-memory frames | Arrow plus your own code (Go has no pandas twin, and that is fine) |
| Numerics | `gonum.org/v1/gonum` |
| Statistics | `gonum/stat` |

Go's data-science side is thin on purpose. For heavy data work, build the pipeline in Polars or
DuckDB (`references/python/data-processing.md`), hand the result over as Parquet or Arrow, and
read it from Go.

## Testing: stdlib plus a few additions

| Need | Use |
|---|---|
| Assertions | `stretchr/testify/require` (stops at first failure); `assert` only inside table-driven loops |
| Snapshots / golden files | `hexops/autogold/v2` (refreshes with `-update`) |
| Property tests | `pgregory.net/rapid` (modern) or stdlib `testing/quick` |
| Mocks | `go.uber.org/mock` (gomock successor) |
| HTTP mocks | `h2non/gock` for outbound calls, stdlib `httptest` for inbound |
| Containers for integration tests | `testcontainers/testcontainers-go` |
| Leaked goroutines | `go.uber.org/goleak` |
| Benchmarks | stdlib `testing.B` with `perf.dev/benchstat` |

Patterns: `references/go/testing.md`.

## Config: `caarlos0/env/v11`

```go
type Settings struct {
    ListenPort  int           `env:"PORT" envDefault:"8080"`
    PostgresURL string        `env:"DATABASE_URL,required"`
    CallTimeout time.Duration `env:"TIMEOUT" envDefault:"30s"`
}

var settings Settings
if err := env.Parse(&settings); err != nil {
    log.Fatal(err)
}
```

Plain 12-factor: defaults through a struct tag, a `required` marker, and parsing of
`time.Duration`, slices and maps. **Bring in viper only when file-based config is also needed**;
most services never need it.

## Vetting a new dependency

Answer these before any new `go get`:

1. Is it alive? A tag in the last 12 months? An active owner?
2. Does it use stdlib-compatible types (`io.Reader`, `context.Context`, `http.Handler`)? A
   home-made `Connection` or `Request` type is a yellow flag.
3. Does it rely on `init()` side effects? **REJECT.** `init()` wrecks testability.
4. Does it call `log.Fatal` or `panic` anywhere besides true programmer-error paths? **REJECT.**
5. Does it take `context.Context` as the first argument? If not, **REJECT**: cancellation is not
   optional.
6. Does it duplicate something already in `go.mod`? Keep only one.

## Sources

- Go Developer Survey 2024: https://go.dev/blog/survey2024-h1-results
- Connect for Go: https://connectrpc.com/docs/go/getting-started
- sqlc: https://docs.sqlc.dev
- bubbletea v2 IME (`SetVirtualCursor(false)`): see `references/go/bubbletea-v2.md`
- CLIProxyAPI (gin, SSE and WebSocket in production): https://github.com/router-for-me/CLIProxyAPI
- slog: https://go.dev/blog/slog
