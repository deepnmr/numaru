# Data modeling: validation in three layers

Go has neither Pydantic nor Zod. **It does not need them**, provided three layers are wired
properly. This page is the reference pattern.

## The layers

```
  untrusted input: HTTP, RPC, CLI (bytes and strings)
  ── layer 1 ──  struct tags via validator/v10, or protovalidate for proto
                 (parsed once)
        │  request DTO → domain value
        ▼
  internal/domain
  ── layer 2 ──  smart constructors over unexported fields
                 NewEmail(s) → (Email, error), NewSku(s) → (Sku, error)
                 nothing is re-checked past this point; the types are the proof
        │  domain value, known valid
        ▼
  internal/store
  ── layer 3 ──  sqlc row structs mapped to and from domain types
                 by hand-written mappers, never by struct tags
```

Every layer parses once into the types of the next one. **A domain function never takes a raw
string and checks it.** If one does, the layer above it failed.

## Layer 1: the HTTP edge with `go-playground/validator/v10`

```go
package handlers

import (
    "errors"

    "github.com/gin-gonic/gin"
    "github.com/go-playground/validator/v10"
)

// PlaceOrderRequest is the JSON body. Its tags drive validation.
type PlaceOrderRequest struct {
    BuyerEmail string `json:"buyer_email" binding:"required,email"`
    Sku        string `json:"sku"         binding:"required,alphanum,min=3,max=32"`
    Quantity   int    `json:"quantity"    binding:"required,gte=1,lte=500"`
    ShipTo     string `json:"ship_to"     binding:"required,iso3166_1_alpha2"`
    Currency   string `json:"currency"    binding:"required,iso4217"`
}

func (h *OrderHandler) Place(c *gin.Context) {
    var body PlaceOrderRequest
    if err := c.ShouldBindJSON(&body); err != nil {
        var invalid validator.ValidationErrors // per-field detail from the validator
        if !errors.As(err, &invalid) {
            c.JSON(400, gin.H{"error": "invalid json"})
            return
        }
        c.JSON(400, gin.H{"errors": describeFields(invalid)})
        return
    }

    // the one place where wire data becomes domain data
    buyer, err := domain.NewEmail(body.BuyerEmail)
    if err != nil {
        c.JSON(400, gin.H{"error": err.Error()})
        return
    }
    sku, err := domain.NewSku(body.Sku)
    if err != nil {
        c.JSON(400, gin.H{"error": err.Error()})
        return
    }

    order, err := h.orders.Place(c.Request.Context(), buyer, sku, body.Quantity)
    if err != nil {
        h.writeServiceError(c, err)
        return
    }
    c.JSON(201, order)
}

func describeFields(invalid validator.ValidationErrors) map[string]string {
    byField := make(map[string]string, len(invalid))
    for _, fe := range invalid {
        byField[fe.Field()] = fe.Tag() + "(" + fe.Param() + ")"
    }
    return byField
}
```

### Tags worth knowing

| Tag | Effect |
|---|---|
| `required` | value must be non-zero |
| `omitempty` (json tag) | field skipped when zero |
| `min=N` / `max=N` | length for strings and slices, value for numbers |
| `gte=N` / `lte=N` / `gt=N` / `lt=N` | numeric comparisons |
| `email` | roughly RFC 5322 |
| `url` | a valid URL |
| `uuid` / `uuid4` / `uuid7` | UUID formats |
| `alphanum` / `alpha` / `numeric` | character classes |
| `iso3166_1_alpha2` | country code such as US, KR, JP |
| `iso4217` | currency code such as USD, KRW |
| `oneof=a b c` | one of the listed literals |
| `dive` | apply the following rules to every slice or map element |
| `eqfield=Field` | must equal another field (password confirmation, for example) |

### Custom validators, registered at startup

```go
func init() {
    engine, ok := binding.Validator.Engine().(*validator.Validate)
    if !ok {
        return
    }
    _ = engine.RegisterValidation("strongpassword", isStrongPassword)
}

func isStrongPassword(fl validator.FieldLevel) bool {
    pw := fl.Field().String()
    return len(pw) >= 12 && hasDigit(pw) && hasUpper(pw) && hasSymbol(pw)
}
```

Keep these rare. A domain rule normally lives in a smart constructor; a validator is the exception.

## Layer 2: domain smart constructors

`references/go/type-patterns.md` covers the details. In short:

```go
package domain

type Sku struct{ code string }

func (s Sku) String() string { return s.code }

func NewSku(input string) (Sku, error) {
    trimmed := strings.TrimSpace(input)
    if n := len(trimmed); n < 3 || n > 32 || !isAlphanum(trimmed) {
        return Sku{}, ErrInvalidSku
    }
    return Sku{code: trimmed}, nil
}
```

**Every domain type with invariants has:**

1. An unexported field that holds the raw form.
2. A `New<Type>(raw) (<Type>, error)` constructor, and no other way in.
3. A `String() string` method for printing.
4. `MarshalJSON` / `UnmarshalJSON` when it crosses a JSON boundary other than the HTTP handlers
   (log payloads, queue messages).
5. Optionally `Scan` and `Value` for `database/sql` (rarely needed with sqlc).

## Layer 3: storage, sqlc rows to domain types

sqlc builds row structs from `.sql` files. **Never put validation tags on them.** Convert rows to
domain types explicitly:

```go
// internal/store/order_store.go
package store

import "billing/internal/domain"

func (s *OrderStore) Find(ctx context.Context, id domain.OrderID) (domain.Order, error) {
    row, err := s.q.FindOrder(ctx, string(id))
    if err != nil {
        return domain.Order{}, err
    }
    return orderFromRow(row)
}

func orderFromRow(r sqlc.OrderRow) (domain.Order, error) {
    sku, err := domain.NewSku(r.Sku)
    if err != nil {
        return domain.Order{}, fmt.Errorf("db invariant: bad sku: %w", err)
    }
    buyer, err := domain.NewEmail(r.BuyerEmail)
    if err != nil {
        // stored data broke an invariant: a programmer error, not a user error
        return domain.Order{}, fmt.Errorf("db invariant: bad buyer email on order %s: %w", r.ID, err)
    }
    return domain.Order{
        ID:     domain.OrderID(r.ID),
        Buyer:  buyer,
        Sku:    sku,
        Placed: r.CreatedAt,
    }, nil
}
```

Yes, the mapping is wordy. **That is intended.** Every field is a conscious decision, and a
refactor lights up every place that must change.

## Tagged unions on the wire

When a payload comes in variants, e.g. `{"type": "invoice.issued", ...}` against
`{"type": "invoice.voided", ...}`:

```go
// DTO that carries the discriminator as a plain string
type EntryDTO struct {
    Kind string          `json:"kind" binding:"required,oneof=issued paid voided"`
    Body json.RawMessage `json:"body" binding:"required"`
}

func decodeInto[T ledger.Entry](body json.RawMessage, kind string) (ledger.Entry, error) {
    var v T
    if err := json.Unmarshal(body, &v); err != nil {
        return nil, fmt.Errorf("decode %s: %w", kind, err)
    }
    return v, nil
}

// ParseEntry turns the DTO into the sealed domain type.
func ParseEntry(dto EntryDTO) (ledger.Entry, error) {
    switch dto.Kind {
    case "issued":
        return decodeInto[ledger.Issued](dto.Body, dto.Kind)
    case "paid":
        return decodeInto[ledger.Paid](dto.Body, dto.Kind)
    case "voided":
        return decodeInto[ledger.Voided](dto.Body, dto.Kind)
    default:
        return nil, fmt.Errorf("unknown entry kind %q", dto.Kind)
    }
}
```

The `oneof` tag rejects unknown kinds; `exhaustive` on the switch catches variants nobody handles.
Together they cover both failure modes.

## Enums: typed string constants, not `iota`

```go
// string-backed: readable in JSON and in a debugger
type Status string

const (
    StatusDraft   Status = "draft"
    StatusOpen    Status = "open"
    StatusSettled Status = "settled"
)

func (s Status) IsValid() bool {
    switch s {
    case StatusDraft, StatusOpen, StatusSettled:
        return true
    }
    return false
}

func (s *Status) UnmarshalJSON(raw []byte) error {
    var text string
    if err := json.Unmarshal(raw, &text); err != nil {
        return err
    }
    if candidate := Status(text); candidate.IsValid() {
        *s = candidate
        return nil
    }
    return fmt.Errorf("invalid status %q", text)
}
```

**Never use an `iota` enum for anything that goes over the wire.** It is sent as an integer, which
(a) makes debugging harder and (b) turns reordering the constants into a silent breaking change.

At the HTTP edge, enforce the set with `binding:"oneof=draft open settled"`.

## Optional fields: `*T` or a sentinel

Three options, best first:

1. **A sentinel zero value**, e.g. `Age int` where `0` means unknown. Works only if zero can never
   be a real value.
2. **`sql.Null<T>`** for database columns: `sql.NullString`, `sql.NullInt64`, `sql.NullTime`.
   sqlc emits these for nullable columns.
3. **`*T`**, only when a JSON payload must tell "absent" apart from "set to zero" (PATCH).

```go
// PATCH body: the pointer tells an absent field (nil) from an empty one ("")
type AmendOrderRequest struct {
    Note   *string `json:"note,omitempty"`
    ShipTo *string `json:"ship_to,omitempty"`
}
```

Keep `*T` out of domain types: it forces nil checks on every consumer. Hold `*T` at the boundary
and unwrap it on the way in.

## AI-typical antipatterns this rejects

| Wrong | Problem | Right |
|---|---|---|
| `func handle(req map[string]any)` | no types, no validation | declare a struct, parse with `validator` |
| `if email != "" { ... }` in the domain | validation in the wrong layer | take `email Email`; no check needed |
| `type Status int` with `iota` on a wire field | reordering breaks clients silently | `type Status string` with literal consts |
| `json:"email,string"` (the `,string` coercion) | magic coercion hides bad input | strict parsing that fails fast |
| `json.Unmarshal` followed by range checks | validating after parsing, in two steps | `validator` tags or a custom `UnmarshalJSON` |
| using the handler DTO as the domain type | ties the wire format to business logic | two separate types, mapped explicitly |

## Sources

- go-playground/validator: https://github.com/go-playground/validator
- gin binding source: https://github.com/gin-gonic/gin/blob/master/binding/json.go
- Parse, don't validate: https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/
- sqlc type overrides: https://docs.sqlc.dev/en/latest/howto/overrides.html
