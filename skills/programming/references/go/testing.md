# Go testing recipes

Go recipes for the discipline in `references/testing.md` (Given/When/Then, fewest mocks, fast AND
accurate): TDD shape, table tests, `require` vs `assert`, golden files, property tests,
testcontainers, goroutine-leak checks.

## Toolbox

| Purpose | Library |
|---|---|
| Assertions | `stretchr/testify/require`; `assert` only inside table loops |
| Mocks | `go.uber.org/mock` (the successor of gomock) |
| Leaked goroutines | `go.uber.org/goleak` |
| Snapshots / golden files | `hexops/autogold/v2` |
| Property-based tests | `pgregory.net/rapid` |
| Mocking outbound HTTP | `h2non/gock` |
| Serving inbound HTTP in tests | stdlib `net/http/httptest` |
| Containers for integration | `testcontainers/testcontainers-go` |
| TUIs | `charm.land/bubbletea/v2/teatest` |
| Benchmarks | stdlib `testing.B` plus `perf.dev/benchstat` |

## Names carry Given/When/Then

Two accepted shapes:

- `Test_<Subject>_<Outcome>_when_<Condition>`
- `Test_<Subject>_<Action>_<ExpectedOutcome>`

```go
func Test_SKU_Parse_uppercases_input(t *testing.T)
func Test_SKU_Parse_rejects_input_without_dash(t *testing.T)
func Test_OrderService_Place_stores_order_when_cart_valid(t *testing.T)
func Test_OrderService_Place_returns_validation_error_when_sku_unknown(t *testing.T)
```

The name alone must say which behavior is asserted. A name that needs a comment is wrong.

## One test, three blocks

```go
func Test_SKU_Parse_rejects_input_without_dash(t *testing.T) {
    // Given
    input := "ABC123"

    // When
    _, err := domain.NewSKU(input)

    // Then
    require.Error(t, err)
    require.ErrorIs(t, err, domain.ErrMalformedSKU)
}
```

`require.*` stops at the first miss: use it for preconditions and main assertions. `assert.*` only
inside table loops, where every case should report.

## Table-driven tests

```go
func Test_SKU_Parse(t *testing.T) {
    cases := []struct {
        name    string
        in      string
        want    string
        wantErr error
    }{
        {"uppercases", "abc-123", "ABC-123", nil},
        {"trims whitespace", "  XYZ-9  ", "XYZ-9", nil},
        {"rejects missing dash", "ABC123", "", domain.ErrMalformedSKU},
        {"rejects empty", "", "", domain.ErrMalformedSKU},
        {"rejects too long", strings.Repeat("A", 64) + "-1", "", domain.ErrMalformedSKU},
    }
    for _, tc := range cases {
        t.Run(tc.name, func(t *testing.T) {
            // When
            sku, err := domain.NewSKU(tc.in)

            // Then
            if tc.wantErr != nil {
                require.ErrorIs(t, err, tc.wantErr)
                return
            }
            require.NoError(t, err)
            assert.Equal(t, tc.want, sku.String())
        })
    }
}
```

Rules:

- A row is one **scenario**, not one **assertion**.
- Subtest names are lowercase sentences. Because of `t.Run(tc.name, ...)` you can select one:
  `go test -run Test_SKU_Parse/rejects_missing_dash`.
- The loop body follows Given/When/Then too.
- Since Go 1.22 the loop variable is per iteration, so drop the old `tc := tc` shadow line. The
  `copyloopvar` linter enforces this.

## Fewer mocks: what to reach for, in order

1. **The real thing.** Domain types, pure functions and value objects are cheap; just build them.
2. **An in-memory fake** that implements the interface, with its own test suite proving it
   behaves like the real implementation.
3. **`httptest.Server`** for HTTP collaborators: a real wire, no internet.
4. **`testcontainers`** for stateful collaborators such as Postgres, Redis, S3-compatible stores
   and Kafka.
5. **gomock**, and ONLY for clocks, randomness and third-party SaaS that has no sandbox.

### A fake worth keeping

```go
type OrderRepo interface {
    Get(ctx context.Context, id domain.OrderID) (domain.Order, error)
    Save(ctx context.Context, o domain.Order) error
}

// MemOrderRepo is production quality and has its own tests.
type MemOrderRepo struct {
    mu     sync.RWMutex
    orders map[domain.OrderID]domain.Order
}

func NewMemOrderRepo() *MemOrderRepo {
    return &MemOrderRepo{orders: make(map[domain.OrderID]domain.Order)}
}

func (r *MemOrderRepo) Get(_ context.Context, id domain.OrderID) (domain.Order, error) {
    r.mu.RLock()
    defer r.mu.RUnlock()
    if o, ok := r.orders[id]; ok {
        return o, nil
    }
    return domain.Order{}, domain.ErrOrderNotFound
}

func (r *MemOrderRepo) Save(_ context.Context, o domain.Order) error {
    r.mu.Lock()
    defer r.mu.Unlock()
    r.orders[o.ID] = o
    return nil
}
```

The fake is observably identical to the real repo. Tests on `MemOrderRepo` survive changes to the
production internals; tests on a gomock stub of `OrderRepo` break.

**Gold standard: the same test passes on the fake AND on the real implementation.** Run the suite
twice, on the fake and on testcontainers. The fake earns its keep when the runs diverge.

### gomock, for what cannot be faked

```go
//go:generate mockgen -source=clock.go -destination=mocks/clock_mock.go -package=mocks

type Clock interface {
    Now() time.Time
}

// inside a test
ctrl := gomock.NewController(t)
clk := mocks.NewMockClock(ctrl)
clk.EXPECT().Now().Return(frozenAt).AnyTimes()
```

Mock the narrowest seam there is. Never mock `OrderRepo` when a fake would do.

## End-to-end scenarios

```go
//go:build e2e

func Test_E2E_customer_can_register_then_sign_in(t *testing.T) {
    // Given: the whole server running in a goroutine
    ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
    defer cancel()

    srv := startServer(t, newTestDB(t)) // real gin engine on a random port, testcontainers Postgres
    defer srv.Close()
    cl := srv.Client()

    // When: register
    res, err := cl.Post(srv.URL+"/api/v1/users", "application/json",
        strings.NewReader(`{"email":"c@shop.test","username":"carol","password":"Secr3t!pass"}`))
    require.NoError(t, err)
    require.Equal(t, 201, res.StatusCode)

    // When: sign in
    res, err = cl.Post(srv.URL+"/api/v1/auth/login", "application/json",
        strings.NewReader(`{"email":"c@shop.test","password":"Secr3t!pass"}`))
    require.NoError(t, err)
    require.Equal(t, 200, res.StatusCode)

    var login struct {
        Token string `json:"token"`
    }
    require.NoError(t, json.NewDecoder(res.Body).Decode(&login))
    require.NotEmpty(t, login.Token)

    // Then: the token opens a protected route
    req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/v1/me", nil)
    req.Header.Set("Authorization", "Bearer "+login.Token)
    res, err = cl.Do(req)
    require.NoError(t, err)
    require.Equal(t, 200, res.StatusCode)
}
```

- `//go:build e2e` separates slow E2E from unit tests; run with `go test -tags=e2e ./...`.
- One story per test; one `Test_E2E_*` per user-visible outcome.
- Real DB (testcontainers), real gin engine, real HTTP. **No mocks**: the goal is integration bugs.
- Every E2E test runs under `context.WithTimeout` so failures cannot hang CI.

## Catching leaked goroutines

```go
package worker

import (
    "testing"

    "go.uber.org/goleak"
)

func TestMain(m *testing.M) {
    goleak.VerifyTestMain(m,
        goleak.IgnoreTopFunction("github.com/prometheus/client_golang/prometheus.(*Registry)..."),
    )
}
```

One line in every package that spawns goroutines; it catches bugs the race detector cannot.

## Golden files with `autogold`

```go
import "github.com/hexops/autogold/v2"

func Test_RootHelp_matches_snapshot(t *testing.T) {
    // Given
    root := newRootCmd()

    // When
    text := captureOutput(t, func() { _ = root.Help() })

    // Then
    autogold.ExpectFile(t, text)
}
```

`go test -update ./...` writes `testdata/Test_RootHelp.golden` on the first run; later runs diff
against it. Re-approve intended changes with `-update`.

**Snapshots are for STRUCTURE, not BEHAVIOR.** Good uses:

- `--help` output of a CLI
- the shape of a JSON response
- generated SQL
- rendered prompts, where you assert structure and not exact wording (see the prompt-test rule in
  `references/testing.md`)

A bad use is a function result that should be checked with `require.Equal` on its real structure.

## Property tests with `rapid`

```go
import "pgregory.net/rapid"

func Test_SKU_Parse_then_String_roundtrips(t *testing.T) {
    rapid.Check(t, func(rt *rapid.T) {
        // Given: any well-formed SKU
        prefix := rapid.StringMatching(`[A-Z]{3,10}`).Draw(rt, "prefix")
        num := rapid.IntRange(1, 99999).Draw(rt, "num")
        input := fmt.Sprintf("%s-%d", prefix, num)

        // When
        first, err := domain.NewSKU(input)
        require.NoError(rt, err)

        // Then: parsing the printed form yields the same value
        again, err := domain.NewSKU(first.String())
        require.NoError(rt, err)
        require.Equal(rt, first, again)
    })
}
```

`rapid` shrinks failures to minimal counterexamples. Use it for:

- Round-trips: parse, serialize, parse again.
- Algebraic laws: sorting yields ordered output, dedup is idempotent, JSON marshal then unmarshal
  is involutive.
- Invariants on random input: the validator never panics, the serializer never emits invalid
  UTF-8.

## HTTP with `httptest`

### Testing your handler

```go
func Test_GetOrder_returns_order_for_known_id(t *testing.T) {
    // Given
    engine := gin.New()
    (&Handler{Orders: newServiceWithFake(t)}).Mount(engine)
    rec := httptest.NewRecorder()
    req := httptest.NewRequest("GET", "/api/v1/orders/o-7", nil)

    // When
    engine.ServeHTTP(rec, req)

    // Then
    require.Equal(t, 200, rec.Code)
    var got domain.Order
    require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
    require.Equal(t, "o-7", string(got.ID))
}
```

### Testing your client against `httptest.NewServer`

```go
func Test_InvoiceClient_retries_after_500(t *testing.T) {
    // Given: an upstream that fails twice, then succeeds
    hits := 0
    upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
        hits++
        if hits <= 2 {
            w.WriteHeader(500)
            return
        }
        w.WriteHeader(200)
        _, _ = w.Write([]byte(`{"ok":true}`))
    }))
    defer upstream.Close()

    // When
    err := invoices.NewClient(upstream.URL).Submit(context.Background())

    // Then
    require.NoError(t, err)
    require.Equal(t, 3, hits)
}
```

`httptest.NewServer` is a real server on a random port; the handler implements the upstream
contract. Your client is verified against that contract, never against upstream internals.

## Determinism rules

- **No `time.Sleep` in tests.** Needing a delay means you need an injected clock.
- **Every CI run uses `go test -shuffle=on`.**
- **Use `go test -count=1`** so the cache cannot hide failures.
- **Wait on the event, do not poll for it.** Prefer channels, callbacks and `t.Cleanup` to
  polling.
- **Call `t.Parallel()`** in tests that share no state. Large suites get 4-8x faster.

A test failing 1 run in 10 is a bug, not flake. The race detector, `-shuffle=on` and ordering
hygiene catch >95% of "flake".

## Benchmarks with `testing.B` and `benchstat`

```go
func Benchmark_NewSKU(b *testing.B) {
    for b.Loop() { // Go 1.24+; replaces the old `for i := 0; i < b.N; i++`
        _, _ = domain.NewSKU("ABC-123")
    }
}
```

```bash
go test -bench=. -count=10 -benchmem ./... | tee bench.txt
benchstat bench.txt   # statistics over the 10 runs
```

Always `-count=10` for stable means; `-benchmem` adds allocations. 5% slower in one run is noise;
10 runs plus benchstat show what is real.

Before/after comparison of a change:

```bash
git stash
go test -bench=. -count=10 ./... > before.txt
git stash pop
go test -bench=. -count=10 ./... > after.txt
benchstat before.txt after.txt
```

## Coverage, and where to aim

```bash
go test -race -shuffle=on -coverprofile=cover.out ./...
go tool cover -html=cover.out -o cover.html
```

**Aim for 80%+ on `internal/domain` and `internal/service`.** Boundary code (handlers, store
mappers) is exercised by integration tests, where line coverage understates what is verified.
Do not chase 100%; the last 5% is mostly error paths that need fault injection.

The `golangci-lint` config enforces no minimum: as a CI gate, coverage becomes goal displacement.
Treat it as feedback, not a requirement.

## TUI tests with `teatest`

```go
import teatest "charm.land/bubbletea/v2/teatest"

func Test_Tally_adds_one_on_space(t *testing.T) {
    // Given
    tm := teatest.NewTestModel(t, newTally(), teatest.WithInitialTermSize(80, 24))

    // When
    tm.Send(tea.KeyPressMsg{Code: ' '})

    // Then
    end := tm.FinalModel(t).(tally)
    require.Equal(t, 1, end.n)
}
```

For regression tests of the full view, snapshot the rendered output with `autogold`. See also
`references/go/bubbletea-v2.md`.

## Rejected patterns

| Bad | Why | Instead |
|---|---|---|
| `if got != want { t.Errorf("expected %v got %v", want, got) }` | Rebuilds `require.Equal` by hand | Use testify |
| `time.Sleep(100 * time.Millisecond)` after starting async work | Flaky | Wait on a completion signal with a bound |
| `t.Skip(...)` to hide a known failure | The bug gets buried | Fix it or open an issue; never skip silently |
| One giant test asserting 12 things | The first failure masks the other 11 | One test per `Then` |
| Snapshotting everything | Freezes formatting, not behavior | Snapshots for structure, asserts for values |
| Mocking every collaborator | Asserts implementation, not behavior | Real or fake; never mock everything |
| Calling private functions from a same-package `_test.go` only | Ties the test to internals | Test through the public API |

## References

- testify: https://github.com/stretchr/testify
- goleak: https://github.com/uber-go/goleak
- autogold: https://github.com/hexops/autogold
- rapid: https://pkg.go.dev/pgregory.net/rapid
- testcontainers-go: https://golang.testcontainers.org
- benchstat: https://pkg.go.dev/golang.org/x/perf/cmd/benchstat
- Dave Cheney, "Go test naming conventions": https://dave.cheney.net/practical-go/presentations/qcon-china.html
