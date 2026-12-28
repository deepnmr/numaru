# Error handling

Typed errors, wrap chains, `errors.Is` / `errors.As`, no panics in libraries, cleanup of
resources. Go errors look simple and hide many traps. These are the standard moves.

## Five rules

1. **Wrap every error on its way up, with `%w` and some context.** A non-trivial call site never
   ends in a bare `return err`.
2. **Compare with `errors.Is`, never `==`.** Wrapping breaks `==`, and `errorlint` bans it.
3. **Extract with `errors.As`, never a type assertion.** Same reason.
4. **`panic` is for programmer errors only.** A library never panics on bad input or a failing
   environment; it returns `(T, error)`.
5. **Release resources with `defer` right after you acquire them.** Not "later".

## Sentinel errors: fixed identities to check against

```go
package domain

import "errors"

var (
    ErrInvalidAmount   = errors.New("domain: invalid amount")
    ErrInvalidCurrency = errors.New("domain: invalid currency")
    ErrInvalidEmail    = errors.New("domain: invalid email")
)

func NewEmail(input string) (Email, error) {
    if !mailShape.MatchString(input) {
        return Email{}, fmt.Errorf("email %q: %w", input, ErrInvalidEmail)
    }
    return Email{addr: strings.ToLower(input)}, nil
}
```

The caller branches on identity:

```go
buyer, err := domain.NewEmail(body.BuyerEmail)
if errors.Is(err, domain.ErrInvalidEmail) {
    return c.JSON(400, gin.H{"error": "email format"})
}
```

`errors.Is` follows the wrap chain. `err == domain.ErrInvalidEmail` is false here, because
`fmt.Errorf` wrapped the sentinel.

## Typed errors: when the caller needs data

Use a struct when callers must read fields: the bad value, the failing field, an upstream status.

```go
type FieldError struct {
    Field string
    Value string
    Rule  string
}

func (e *FieldError) Error() string {
    return fmt.Sprintf("validation: %s=%q failed %s", e.Field, e.Value, e.Rule)
}

// optional sentinel so errors.Is(err, ErrValidation) also matches
var ErrValidation = errors.New("validation")

func (e *FieldError) Is(target error) bool { return target == ErrValidation }
```

The caller:

```go
var fieldErr *FieldError
if err := orders.Save(ctx, order); errors.As(err, &fieldErr) {
    c.JSON(400, gin.H{"field": fieldErr.Field, "rule": fieldErr.Rule})
    return
}
```

**`errors.As` needs a non-nil pointer to the target, which is itself usually a pointer**
(`*ConcreteError`). Dropping the leading `*` from the target type is the most common mistake.

## Wrapping: `%w` is required

```go
// wrong: no context at all
return err

// wrong: %v cuts the chain, so errors.Is/As stop working
return fmt.Errorf("could not save order: %v", err)

// right: %w keeps the chain
return fmt.Errorf("save order %s: %w", orderID, err)
```

`errorlint` flags `%v` where `%w` belongs. **Wrap once per layer** and add only the smallest
useful fact:

| Layer | Wrap text |
|---|---|
| api/handler | `"place order request: %w"` |
| service | `"check inputs: %w"` |
| domain | `"email %q: %w"` |

No frame repeats another. The final message reads like a path:
`place order request: check inputs: email "bob": domain: invalid email`.

### `errors.Join` for several errors at once

```go
// check every field and keep every failure
var problems []error
if _, err := NewSku(body.Sku); err != nil {
    problems = append(problems, fmt.Errorf("sku: %w", err))
}
if _, err := NewEmail(body.BuyerEmail); err != nil {
    problems = append(problems, fmt.Errorf("buyer_email: %w", err))
}
if len(problems) > 0 {
    return errors.Join(problems...)
}
```

`errors.Is` still looks into each joined error. Use it for batch validation reports, not for
gluing two unrelated errors together.

## Panics

**Banned:**

- Wherever a `(T, error)` return is possible.
- In HTTP handlers. gin's `Recovery` middleware catches the panic, but the error context is gone
  by then.
- In any goroutine that outlives its request.

**Allowed, with a comment that says why:**

- Package-level map literals, e.g. `var statusLabels = map[Status]string{...}`, paired with a
  `func init()` that panics if some constant has no entry. The bug shows up at startup instead
  of at runtime.
- The `Must*` convention for startup failures that cannot be recovered:

  ```go
  func MustParseURL(raw string) *url.URL {
      parsed, err := url.Parse(raw)
      if err != nil {
          panic(err)
      }
      return parsed
  }

  // only with literals fixed at compile time
  var billingAPI = MustParseURL("https://billing.example.com")
  ```

- The `default:` branch of an exhaustive switch over a sealed interface; see
  `references/go/type-patterns.md`.

`revive`'s `error-return` rule marks suspicious panic sites. Treat each one as a bug.

## `defer` for resources

```go
func exportLedger(path string, data []byte) (err error) {
    out, err := os.Create(path)
    if err != nil {
        return fmt.Errorf("create %s: %w", path, err)
    }
    defer func() {
        if closeErr := out.Close(); closeErr != nil && err == nil {
            err = fmt.Errorf("close %s: %w", path, closeErr)
        }
    }()

    if _, err := out.Write(data); err != nil {
        return fmt.Errorf("write %s: %w", path, err)
    }
    return nil
}
```

What matters:

- The deferred close comes directly after `os.Create`, never further down.
- The named return `(err error)` lets the deferred close overwrite it when closing fails.
- `bodyclose` finds a missing `defer resp.Body.Close()` on HTTP responses.
- `sqlclosecheck` finds a missing `defer rows.Close()` on SQL rows.

### `errors.Join` when cleanup can fail too

```go
func importLedger(path string) (err error) {
    in, err := os.Open(path)
    if err != nil {
        return err
    }
    defer func() { err = errors.Join(err, in.Close()) }()
    // ... read from in ...
    return nil
}
```

If both the work and `Close` fail, `errors.Join` reports both and loses neither.

## One funnel for HTTP error responses

Write a single helper and send every handler error through it:

```go
package httperr

type APIError struct {
    Status  int    `json:"-"`
    Code    string `json:"code"`
    Message string `json:"message"`
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

var (
    BadRequest   = &APIError{Status: 400, Code: "bad_request", Message: "bad request"}
    Unauthorized = &APIError{Status: 401, Code: "unauthorized", Message: "unauthorized"}
    NotFound     = &APIError{Status: 404, Code: "not_found", Message: "resource not found"}
    Internal     = &APIError{Status: 500, Code: "internal", Message: "internal error"}
)

// From maps any error onto an API error.
func From(err error) *APIError {
    if err == nil {
        return nil
    }
    var already *APIError
    if errors.As(err, &already) {
        return already
    }
    switch {
    case errors.Is(err, ErrUnauthorized):
        return Unauthorized
    case errors.Is(err, ErrNotFound):
        return NotFound
    case errors.Is(err, domain.ErrInvalidEmail), errors.Is(err, domain.ErrInvalidSku):
        return &APIError{Status: 400, Code: "validation", Message: err.Error()}
    default:
        // not mapped: log the whole chain, answer with a generic error
        slog.Error("unmapped error", slog.Any("err", err))
        return Internal
    }
}

func Write(c *gin.Context, err error) {
    resp := From(err)
    c.JSON(resp.Status, resp)
}
```

Handlers shrink to almost nothing:

```go
func (h *OrderHandler) Cancel(c *gin.Context) {
    order, err := h.orders.Cancel(c.Request.Context(), c.Param("id"))
    if err != nil {
        httperr.Write(c, err)
        return
    }
    c.JSON(200, order)
}
```

## `errgroup`: errors across goroutines

```go
import "golang.org/x/sync/errgroup"

func downloadAll(ctx context.Context, links []string) ([][]byte, error) {
    group, ctx := errgroup.WithContext(ctx)
    group.SetLimit(8) // at most 8 in flight

    bodies := make([][]byte, len(links))
    for idx, link := range links {
        group.Go(func() error {
            data, err := download(ctx, link)
            if err != nil {
                return fmt.Errorf("download %s: %w", link, err)
            }
            bodies[idx] = data
            return nil
        })
    }
    if err := group.Wait(); err != nil {
        return nil, err
    }
    return bodies, nil
}
```

- `errgroup.WithContext` cancels the remaining work after the first error.
- `SetLimit` caps concurrency.
- Only the first non-nil error comes back; the rest are dropped by design.

The full pattern is in `references/go/concurrency.md`.

## Logging errors: structured, and only once

```go
slog.ErrorContext(ctx, "save order failed",
    slog.Any("err", err), // renders the whole %w chain
    slog.String("order_id", string(orderID)),
)
```

**Log at the outermost frame, once.** Logging at each wrap site turns one failure into five lines.

`sloglint` enforces `slog.Any("err", err)` rather than `slog.String("err", err.Error())`, because
the first keeps the chain for handlers that walk the value.

## Antipatterns

| Wrong | Problem | Right |
|---|---|---|
| `_ = err` | silently ignored | handle it, log it, or wrap it |
| ten levels of `if err != nil { return err }` with no wrap | no path in the message | add one fact per layer: `fmt.Errorf("step: %w", err)` |
| `panic(err)` in an HTTP handler | chain lost, lands in gin Recovery | `httperr.Write(c, err)` |
| `err.Error() == "some string"` | brittle, fails once wrapped | define a sentinel, use `errors.Is` |
| `if err == sql.ErrNoRows` | fails once wrapped | `errors.Is(err, sql.ErrNoRows)` |
| a catch-all `log.Fatal(err)` in a library | kills the caller's process | return the error; `main` decides |
| a typed nil pointer returned as `error` | the classic "nil != nil" bug | return a literal `nil` |

The last one deserves a demo:

```go
// BUG: the interface is non-nil even though the pointer inside is nil
func lookup() error {
    var notFound *LookupError // nil
    return notFound           // err == nil is now FALSE
}

if err := lookup(); err != nil {
    // we get here, yet err.(*LookupError) is nil: a panic waiting to happen
}
```

The fix is to return a literal `nil`, never a typed nil. `nilnil` catches this in `(T, error)`
returns.

## Sources

- Go blog, working with errors since Go 1.13: https://go.dev/blog/go1.13-errors
- `errors.Join` (Go 1.20+): https://pkg.go.dev/errors#Join
- errorlint: https://github.com/polyfloyd/go-errorlint
- nilaway (nil interface checks): https://github.com/uber-go/nilaway
