# Concurrency in Go

Goroutines, `context`, `errgroup`, channels, locks, and the habits that stop goroutines from
leaking. Go makes concurrent work trivial to start and easy to get wrong; these rules are
deliberately dull.

## Four rules with no exceptions

1. Every public function that does I/O or can be cancelled takes `ctx context.Context` **first**.
2. Every `go` statement has a known way to stop. If you cannot say how it ends, do not start it.
3. Every test run uses `-race`; `Taskfile.yml` and CI both enforce it.
4. Every package that starts goroutines runs `goleak` from `TestMain`. It finds leaks the race
   detector cannot.

## `context.Context` carries cancellation

```go
// Right: ctx comes first and flows into every dependency.
func (s *OrderService) Place(ctx context.Context, sku SKU) (Order, error) {
    order, err := s.repo.Save(ctx, sku)
    if err != nil {
        return Order{}, fmt.Errorf("save order: %w", err)
    }
    if err = s.billing.Charge(ctx, order); err != nil {
        return Order{}, fmt.Errorf("charge order: %w", err)
    }
    return order, nil
}

// Wrong: a new root context cuts the link to request cancellation.
func (s *OrderService) PlaceDetached(sku SKU) (Order, error) {
    ctx := context.Background() // contextcheck flags this
    ...
}
```

`contextcheck` (enabled in `references/go/golangci-strict.md`) rejects `context.Background()` in a
function that already has a `ctx context.Context` in scope.

### Keep `context.Value` rare

```go
type traceKey struct{ label string } // unexported struct key, never a bare string

var correlationKey = traceKey{"correlation_id"}

func WithCorrelationID(ctx context.Context, id string) context.Context {
    return context.WithValue(ctx, correlationKey, id)
}

func CorrelationID(ctx context.Context) string {
    id, _ := ctx.Value(correlationKey).(string)
    return id
}
```

- Keys are unexported struct types, so packages cannot collide.
- Values are request-scoped metadata only (request ID, auth subject, trace span). **Never**
  application-wide dependencies.
- Loggers, DB pools and config are fields of the service struct.

### `WithTimeout` / `WithCancel` always get `defer cancel()`

```go
ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
defer cancel() // mandatory; fatcontext reports a missing one
if err := reconcileLedger(ctx); err != nil { ... }
```

Skipping it keeps the derived context's goroutine alive until the parent ends. Vet's `lostcancel`
check reports it.

## `errgroup`: structured concurrency

`golang.org/x/sync/errgroup` is Go's counterpart to Python's `asyncio.TaskGroup` and Rust's
`JoinSet`. Use it instead of raw `go` for any set of related goroutines.

```go
func DownloadInvoices(ctx context.Context, ids []InvoiceID) ([][]byte, error) {
    pdfs := make([][]byte, len(ids))
    g, ctx := errgroup.WithContext(ctx)
    g.SetLimit(8) // no cap means a production outage waiting to happen
    for i, id := range ids {
        g.Go(func() error {
            pdf, err := renderPDF(ctx, id)
            if err != nil {
                return fmt.Errorf("render invoice %s: %w", id, err)
            }
            pdfs[i] = pdf
            return nil
        })
    }
    if err := g.Wait(); err != nil {
        return nil, err
    }
    return pdfs, nil
}
```

- `WithContext(parent)` returns a child context cancelled by the **first non-nil error**; all
  running goroutines see `ctx.Done()` and return.
- `SetLimit(n)` blocks `g.Go(...)` while `n` are in flight. **Always set it**; unbounded fan-out
  kills services.
- `g.Wait()` returns only the **first** error and drops the rest. To keep all, collect them under
  a `sync.Mutex` inside each `g.Go` body (`failures = append(failures, err)`) and return
  `errors.Join(failures...)` after `Wait`.

## Leak detection with `goleak`

```go
package ledger_test

func TestMain(m *testing.M) { goleak.VerifyTestMain(m) } // go.uber.org/goleak
```

One line in a `*_test.go` file makes goleak check the package after its tests. A leftover goroutine
fails the run and the report names it. Typical culprit: a goroutine started in setup and never
joined (connection pools, background workers, ticker loops). `-race` does **not** catch this.

Exclude a goroutine that is meant to live forever (singleton worker, metrics exporter):

```go
goleak.VerifyTestMain(m,
    goleak.IgnoreTopFunction("github.com/prometheus/client_golang/prometheus.(*Registry).Push"),
)
```

## Channels

### Directions in signatures

```go
func emit(dst chan<- Shipment)
func drain(src <-chan Shipment)
func stage(src <-chan Shipment, dst chan<- Shipment)
```

A receive-only parameter cannot close the producer's channel.

### Closing

- The **sender** closes. Never the receiver, never each of several senders.
- Several senders: share a `sync.WaitGroup` and let one extra goroutine close.
- Closing a closed channel panics, closing a `nil` channel panics, sending on a closed channel
  panics. Receiving from a closed channel yields the zero value and `ok == false`.

Fan-in, many producers, one closer:

```go
func merge(ctx context.Context, feeds ...<-chan Shipment) <-chan Shipment {
    merged := make(chan Shipment)
    var wg sync.WaitGroup
    wg.Add(len(feeds))
    for _, feed := range feeds {
        go func() {
            defer wg.Done()
            for s := range feed {
                select {
                case <-ctx.Done():
                    return
                case merged <- s:
                }
            }
        }()
    }
    go func() { wg.Wait(); close(merged) }()
    return merged
}
```

### `select`

```go
select {
case <-ctx.Done():
    return ctx.Err()
case evt := <-updates:
    apply(evt)
case <-time.After(5 * time.Second):
    return ErrTimeout
}
```

- `time.After` allocates a timer per call: fine for an occasional select, **not in hot loops**.
  For repeated selects use one `time.NewTimer` and `Reset` it.
- Adding `default:` turns `select` into a non-blocking check. Do it only on purpose.

### Buffered or unbuffered

- `make(chan T)`: synchronous handoff, the sender waits for a receiver. For *coordination*.
- `make(chan T, n)`: asynchronous up to `n`. For *decoupling producer rate from consumer rate*.

Size 1 gives a **non-blocking signal**:

```go
wake := make(chan struct{}, 1)
select { // signaller: send at most once, never block
case wake <- struct{}{}:
default: // already pending
}
<-wake // waiter
```

## Choose the highest level that works

1. Channels ("share memory by communicating"), `errgroup`, `sync.WaitGroup`. Preferred.
2. `sync.RWMutex` (many readers, rare writer), `sync.Mutex` (mutual exclusion).
3. `atomic.Int64`, `atomic.Pointer` (single-word, lock-free).
4. `unsafe.Pointer` plus barriers for custom lock-free code. Rare; needs `-race` **and** review.

### The mutex stays inside the type

```go
type PriceBook struct {
    mu     sync.RWMutex
    prices map[SKU]Money
}

func (b *PriceBook) Put(sku SKU, p Money) {
    b.mu.Lock()
    defer b.mu.Unlock()
    b.prices[sku] = p
}

func (b *PriceBook) Lookup(sku SKU) (Money, bool) {
    b.mu.RLock()
    defer b.mu.RUnlock()
    p, found := b.prices[sku]
    return p, found
}
```

- A `sync.Mutex` is **not** copyable; vet's `copylocks` catches `b2 := b1`.
- Put `defer mu.Unlock()` on the line after `Lock()`. A missed unlock is the top deadlock cause.
- Never call outside code (callbacks, listeners) while holding the lock: snapshot, unlock, then
  call out.

### `sync.OnceValue` / `sync.OnceFunc` (Go 1.21+)

Typed lazy init that replaces `sync.Once` plus a package variable:

```go
var settings = sync.OnceValue(func() Settings {
    var s Settings
    if err := env.Parse(&s); err != nil {
        panic(err)
    }
    return s
})
```

### Atomics: typed API only

```go
var processed atomic.Int64 // Go 1.19+
processed.Add(1)
total := processed.Load()

atomic.AddInt64(&processed, 1) // never: the old function style is not type-safe
```

## Time: inject a clock

```go
type Clock interface{ Now() time.Time }

type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

type BillingService struct{ clock Clock }

// tests, with github.com/benbjohnson/clock:
mock := clock.NewMock()
mock.Set(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
svc := &BillingService{clock: mock}
```

**Domain and service code never calls `time.Now()`.** It hides a dependency: tests go flaky,
retries depend on the time of day, expiry cannot be tested.

`time.Sleep` in production code is a smell. Use `time.NewTicker` for periodic work (with a
`<-ctx.Done()` exit), `time.NewTimer` for one-shot delays, and `time.After` ONLY inside `select`
and ONLY off hot paths.

## Race detector: mandatory in CI

```bash
go test -race -shuffle=on -count=1 ./...
```

- `-race` instruments memory access and reports data races at run time. Roughly 10x slower: fine
  for tests, not for production.
- `-shuffle=on` randomizes test order and exposes hidden ordering dependencies.
- `-count=1` bypasses the test cache, so "pass" is not a three-week-old result.

A test that fails only under `-race` has found a real bug. Fix the race; never disable the test.

## Antipatterns

| Wrong | Problem | Instead |
|---|---|---|
| `go func() { ... }()` with no ctx | Leaks at shutdown | `errgroup.WithContext`, or pass ctx |
| Plain `time.Sleep(d)` in production | Blocks, untestable | `time.NewTimer` in a select with `ctx.Done()` |
| Channel of `interface{}` | Type is lost | Typed channel; sealed interface for variants |
| Struct holding `sync.Mutex` passed by value | Copied locks, undefined behaviour | Pointer receivers; `copylocks` catches it |
| Lock around a whole request handler | Serializes the API | Smallest possible critical section |
| `for { select { ... } }` without `<-ctx.Done()` | Cannot stop | ctx case in every long-lived select |
| `wg.Add(1)` inside the goroutine | Race: `Wait` may return first | `Add` **before** `go` |

## Sources

- Go memory model: https://go.dev/ref/mem
- errgroup: https://pkg.go.dev/golang.org/x/sync/errgroup
- goleak: https://github.com/uber-go/goleak
- Pipelines (Go blog): https://go.dev/blog/pipelines
- `testing/synctest` (Go 1.24+, experimental, time-controlled tests): https://go.dev/blog/synctest
