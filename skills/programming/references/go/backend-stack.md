# HTTP backend: gin, slog, validator, pgx

The default production HTTP service skeleton, taken from
[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI): a production proxy for OpenAI,
Gemini, Claude and Codex APIs with SSE streaming, WebSocket upgrades, request logging and config
hot reload.

Prefer echo or chi? Read `references/go/libraries.md` first. gin wins on ecosystem, not technical
merit, and the margin is large enough to matter.

## Module requirements

```go
module github.com/acme/billing

go 1.23

require (
    github.com/caarlos0/env/v11 v11.2.2
    github.com/gin-gonic/gin v1.10.1
    github.com/go-playground/validator/v10 v10.22.1
    github.com/google/uuid v1.6.0
    github.com/jackc/pgx/v5 v5.7.6
    golang.org/x/sync v0.18.0
)
```

## Layout

```
cmd/server/main.go     at most 50 LOC: flags, then run.Execute(ctx)
internal/cmd/run.go    about 150 LOC: signals, config loading, server.Run
internal/config/       env-driven Config struct
internal/obs/          slog setup (logger.go)
internal/api/          server.go: gin.Engine, routes, http.Server
  middleware/          request_id, recovery, request_logging, cors, auth
  handlers/            one file per resource (customers.go); streams.go for SSE and WebSocket
internal/domain/       smart-constructor types (Email, CustomerID, ...)
internal/service/      business rules
internal/store/        pgx + sqlc
```

## `cmd/server/main.go`

```go
func main() {
    ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
    defer stop()

    if err := cmd.Execute(ctx); err != nil {
        slog.Error("fatal", slog.Any("err", err))
        os.Exit(1)
    }
}
```

That is all of `main`. Anything more is a smell.

## `internal/config/config.go`

```go
type Config struct {
    // Listener
    Host string `env:"HOST" envDefault:"0.0.0.0"`
    Port int    `env:"PORT" envDefault:"8080"`

    // Storage
    DatabaseURL string `env:"DATABASE_URL,required"`

    // Timeouts
    ReadTimeout     time.Duration `env:"READ_TIMEOUT" envDefault:"15s"`
    ShutdownTimeout time.Duration `env:"SHUTDOWN_TIMEOUT" envDefault:"20s"`
    WriteTimeout    time.Duration `env:"WRITE_TIMEOUT" envDefault:"30s"`

    // Runtime
    Env       string `env:"ENV" envDefault:"development"`
    LogFormat string `env:"LOG_FORMAT" envDefault:"json"`
    LogLevel  string `env:"LOG_LEVEL" envDefault:"info"`
}

func Load() (Config, error) {
    var c Config
    err := env.Parse(&c)
    return c, err
}
```

## `internal/obs/logger.go`: request ID on every line

```go
type key struct{ n string }

var reqIDKey = key{"request_id"}

func WithRequestID(ctx context.Context, id string) context.Context {
    return context.WithValue(ctx, reqIDKey, id)
}

// reqIDHandler adds request_id to each record when the context carries one.
type reqIDHandler struct{ slog.Handler }

func (h *reqIDHandler) Handle(ctx context.Context, rec slog.Record) error {
    if id, _ := ctx.Value(reqIDKey).(string); id != "" {
        rec.AddAttrs(slog.String("request_id", id))
    }
    return h.Handler.Handle(ctx, rec)
}

func NewLogger(level, format string) *slog.Logger {
    var lvl slog.Level
    _ = lvl.UnmarshalText([]byte(level))
    opts := &slog.HandlerOptions{AddSource: true, Level: lvl}

    var base slog.Handler = slog.NewJSONHandler(os.Stdout, opts)
    if format == "text" {
        base = slog.NewTextHandler(os.Stdout, opts)
    }
    return slog.New(&reqIDHandler{Handler: base})
}
```

## `internal/api/server.go`

```go
type Server struct {
    cfg  config.Config
    log  *slog.Logger
    http *http.Server
}

func New(cfg config.Config, log *slog.Logger, h *handlers.Handler) *Server {
    gin.SetMode(gin.ReleaseMode)
    engine := gin.New()

    // Order is significant; see the next section.
    engine.Use(
        middleware.RequestID(),         // first: every later layer sees the ID
        middleware.Recovery(log),       // wraps everything after it
        middleware.RequestLogger(log),
        middleware.CORS(),
    )
    h.Mount(engine)

    return &Server{
        cfg: cfg,
        log: log,
        http: &http.Server{
            Addr:         fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
            Handler:      engine,
            ReadTimeout:  cfg.ReadTimeout,
            WriteTimeout: cfg.WriteTimeout,
        },
    }
}

func (s *Server) Run(ctx context.Context) error {
    failed := make(chan error, 1)
    go func() {
        defer close(failed)
        s.log.InfoContext(ctx, "server starting", slog.String("addr", s.http.Addr))
        if err := s.http.ListenAndServe(); err != nil && err != http.ErrServerClosed {
            failed <- err
        }
    }()

    select {
    case err := <-failed:
        return err
    case <-ctx.Done():
        s.log.InfoContext(ctx, "shutdown signal received")
        drainCtx, cancel := context.WithTimeout(context.Background(), s.cfg.ShutdownTimeout)
        defer cancel()
        return s.http.Shutdown(drainCtx)
    }
}
```

- Use `gin.New()`, not `gin.Default()`. `Default()` installs `Logger()` (plain text, not slog) and
  `Recovery()` (no way to inject a logger). Both are replaced here.
- `gin.SetMode(gin.ReleaseMode)` turns off debug output. Assume production.
- Give `http.Server` explicit timeouts. Leaving them unset is a DoS waiting to happen.
- Graceful stop: SIGINT or SIGTERM cancels `ctx`, then `Shutdown` lets in-flight requests finish
  for up to `ShutdownTimeout`.

## Middleware order

`RequestID` (1) -> `Recovery` (2) -> `Logger` (3) -> `CORS` (4) -> `Auth` (5) -> handler

1. **RequestID** runs first so every layer after it has the ID.
2. **Recovery** covers everything that follows; a panic inside CORS is still caught.
3. **Logger** sees both the request ID and any recovered panic.
4. **CORS** comes before Auth, because an OPTIONS preflight has to answer without credentials.
5. **Auth** is the last cross-cutting layer. Route-specific checks such as admin-only go on a
   sub-group with extra middleware.

```go
// No credentials needed.
open := r.Group("/api/v1")
{
    open.GET("/healthz", h.Healthz)
    open.POST("/auth/login", h.Login)
}

// Signed-in callers.
member := r.Group("/api/v1", middleware.Auth(authSvc))
{
    member.POST("/customers", h.CreateCustomer)
    member.GET("/customers/:id", h.GetCustomer)
}

// Admins only.
staff := r.Group("/api/v1/admin", middleware.Auth(authSvc), middleware.RequireRole("admin"))
{
    staff.GET("/customers", h.ListAllCustomers)
}
```

## Middleware bodies

### Request ID

```go
func RequestID() gin.HandlerFunc {
    return func(c *gin.Context) {
        id := c.GetHeader("X-Request-ID")
        if id == "" {
            id = uuid.Must(uuid.NewV7()).String()
        }
        c.Header("X-Request-ID", id)
        c.Request = c.Request.WithContext(obs.WithRequestID(c.Request.Context(), id))
        c.Next()
    }
}
```

### Recovery

```go
func Recovery(log *slog.Logger) gin.HandlerFunc {
    return func(c *gin.Context) {
        defer func() {
            rec := recover()
            if rec == nil {
                return
            }
            log.ErrorContext(c.Request.Context(), "panic recovered",
                slog.String("stack", string(debug.Stack())),
                slog.Any("panic", rec),
            )
            if !c.Writer.Written() {
                c.JSON(http.StatusInternalServerError, gin.H{"error": "internal_error"})
            }
            c.Abort()
        }()
        c.Next()
    }
}
```

### Request log

```go
func RequestLogger(log *slog.Logger) gin.HandlerFunc {
    return func(c *gin.Context) {
        began := time.Now()
        c.Next()
        log.InfoContext(c.Request.Context(), "http request",
            slog.String("method", c.Request.Method),
            slog.String("path", c.Request.URL.Path),
            slog.String("ip", c.ClientIP()),
            slog.Int("status", c.Writer.Status()),
            slog.Int("bytes", c.Writer.Size()),
            slog.Duration("elapsed", time.Since(began)),
        )
    }
}
```

`sloglint` requires typed attributes such as `slog.String(...)` rather than `slog.Any("path", ...)`.
Keep that form.

### CORS

```go
func CORS() gin.HandlerFunc {
    return func(c *gin.Context) {
        h := c.Writer.Header()
        h.Set("Access-Control-Allow-Origin", "*")
        h.Set("Access-Control-Allow-Headers", "*")
        h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
        if c.Request.Method != http.MethodOptions {
            c.Next()
            return
        }
        c.AbortWithStatus(http.StatusNoContent)
    }
}
```

The OPTIONS short-circuit is deliberate: preflight must NOT reach Auth.

## Handler shape

```go
type Handler struct {
    Customers *service.CustomerService
}

func (h *Handler) Mount(r gin.IRouter) {
    v1 := r.Group("/api/v1")
    v1.GET("/customers/:id", h.GetCustomer)
    v1.POST("/customers", h.CreateCustomer)
}

type createCustomerBody struct {
    Email  string `json:"email"  binding:"required,email"`
    Handle string `json:"handle" binding:"required,alphanum,min=3,max=32"`
}

func (h *Handler) CreateCustomer(c *gin.Context) {
    var body createCustomerBody
    if err := c.ShouldBindJSON(&body); err != nil {
        respondBindError(c, err)
        return
    }

    email, err := domain.NewEmail(body.Email)
    if err != nil {
        httperr.Write(c, err)
        return
    }
    handle, err := domain.NewHandle(body.Handle)
    if err != nil {
        httperr.Write(c, err)
        return
    }

    created, err := h.Customers.Create(c.Request.Context(), email, handle)
    if err != nil {
        httperr.Write(c, err)
        return
    }
    c.JSON(http.StatusCreated, created)
}

func respondBindError(c *gin.Context, err error) {
    var verrs validator.ValidationErrors
    if !errors.As(err, &verrs) {
        c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_json"})
        return
    }
    fields := make(map[string]string, len(verrs))
    for _, fe := range verrs {
        fields[fe.Field()] = fe.Tag()
    }
    c.JSON(http.StatusBadRequest, gin.H{"errors": fields})
}
```

Validator tags are listed in `references/go/data-modeling.md`. The `httperr.Write` error funnel
is in `references/go/error-handling.md`.

## SSE streaming in production

CLIProxyAPI serves OpenAI-compatible SSE to hundreds of concurrent clients this way:

```go
func (h *Handler) StreamReport(c *gin.Context) {
    ctx, cancel := context.WithCancel(c.Request.Context())
    defer cancel()

    // Headers before any body bytes.
    c.Header("Cache-Control", "no-cache")
    c.Header("Connection", "keep-alive")
    c.Header("Content-Type", "text/event-stream")
    c.Header("X-Accel-Buffering", "no") // stop nginx from buffering

    flusher, ok := c.Writer.(http.Flusher)
    if !ok {
        httperr.Write(c, errors.New("streaming unsupported"))
        return
    }

    parts, failures := h.svc.StreamReport(ctx, req)
    for {
        select {
        case <-ctx.Done():
            return // the client went away
        case err := <-failures:
            // Report the failure as an SSE event, then stop.
            fmt.Fprintf(c.Writer, "event: error\ndata: %s\n\n", err.Error())
            flusher.Flush()
            return
        case part, open := <-parts:
            if !open {
                fmt.Fprint(c.Writer, "data: [DONE]\n\n")
                flusher.Flush()
                return
            }
            fmt.Fprintf(c.Writer, "data: %s\n\n", part)
            flusher.Flush()
        }
    }
}
```

- **Set headers before the first `Write`.** If you do not, gin sets `Content-Type: text/plain`.
- **Streaming depends on `c.Writer.(http.Flusher)`.** Skip `flusher.Flush()` and the client gets
  one buffered blob at the very end.
- **Always handle `<-ctx.Done()`.** When the client disconnects, upstream work has to stop, or you
  keep generating tokens nobody reads.
- **Each event ends with `\n\n`; the wire format requires it.** Without it the client never sees
  the event.

## WebSocket upgrade

`gorilla/websocket` is still the standard WebSocket library in 2026.

```go
import "github.com/gorilla/websocket"

var wsUpgrader = websocket.Upgrader{
    CheckOrigin:     func(*http.Request) bool { return true }, // restrict this in production
    ReadBufferSize:  4096,
    WriteBufferSize: 4096,
}

func (h *Handler) Echo(c *gin.Context) {
    conn, err := wsUpgrader.Upgrade(c.Writer, c.Request, nil)
    if err != nil {
        slog.ErrorContext(c.Request.Context(), "ws upgrade failed", slog.Any("err", err))
        return
    }
    defer conn.Close()

    for {
        kind, payload, err := conn.ReadMessage()
        if err != nil {
            return
        }
        if err = conn.WriteMessage(kind, payload); err != nil {
            return
        }
    }
}
```

Long-lived connections need keepalive: `conn.SetReadDeadline` together with `SetPongHandler`. The
`wsrelay` package in CLIProxyAPI is a working reference.

## pgx pool: injected, never a global

```go
func OpenPool(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
    cfg, err := pgxpool.ParseConfig(dsn)
    if err != nil {
        return nil, fmt.Errorf("parse dsn: %w", err)
    }
    cfg.MinConns = 5
    cfg.MaxConns = 25
    cfg.MaxConnIdleTime = 30 * time.Minute
    cfg.MaxConnLifetime = time.Hour

    pool, err := pgxpool.NewWithConfig(ctx, cfg)
    if err != nil {
        return nil, fmt.Errorf("connect: %w", err)
    }
    if err = pool.Ping(ctx); err != nil {
        pool.Close()
        return nil, fmt.Errorf("ping: %w", err)
    }
    return pool, nil
}
```

Queries are covered in `references/go/sqlc-pgx.md`.

## Health endpoint

```go
func (h *Handler) Healthz(c *gin.Context) {
    if err := h.pool.Ping(c.Request.Context()); err != nil {
        c.JSON(503, gin.H{"db": "down", "error": err.Error()})
        return
    }
    c.JSON(200, gin.H{"ok": true})
}
```

Mount it BEFORE auth. Health checks never require credentials.

## Testing a route

```go
func TestCreateCustomer_valid_body_gives_201(t *testing.T) {
    // Given
    h := newTestHandler(t)
    engine := gin.New()
    h.Mount(engine)
    req := httptest.NewRequest("POST", "/api/v1/customers",
        strings.NewReader(`{"email":"ops@acme.io","handle":"acmeops"}`))
    req.Header.Set("Content-Type", "application/json")
    rec := httptest.NewRecorder()

    // When
    engine.ServeHTTP(rec, req)

    // Then
    require.Equal(t, http.StatusCreated, rec.Code)
    var out struct {
        ID string `json:"id"`
    }
    require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
    require.NotEmpty(t, out.ID)
}
```

Full patterns (testcontainers, table-driven tests, goleak) are in `references/go/testing.md`.

## Sources

[gin](https://gin-gonic.com/docs/), [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI),
[pgxpool](https://pkg.go.dev/github.com/jackc/pgx/v5/pgxpool),
[SSE spec](https://html.spec.whatwg.org/multipage/server-sent-events.html),
[`http.Server.Shutdown`](https://pkg.go.dev/net/http#Server.Shutdown).
