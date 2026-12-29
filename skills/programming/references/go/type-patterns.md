# Type patterns

Go's type system is small. These patterns get most of the compile-time safety back that Python,
TypeScript and Rust give for free.

The core four:

1. **Named types** that brand primitives (what `NewType` or a branded TS type does elsewhere).
2. **Smart constructors over unexported fields**, which is how Go does parse-don't-validate.
3. **Sealed interfaces** as sum types, checked by a `type switch` and the `exhaustive` linter.
4. **Constrained generics** for bounded polymorphism (Go 1.18+).

Sections 5 to 7 cover type assertions, pointers versus values, and `any`.

## 1. Named types

Two types can share an underlying type and still mean different things. The checker rejects
*implicit* mixing; an explicit conversion always compiles. Treat the brand as a contract that you
enforce at the boundaries.

```go
package billing

type InvoiceID string
type CustomerID string
type RawEmail string // straight from input, not yet checked

func LoadInvoice(id InvoiceID) Invoice { /* ... */ }

inv := InvoiceID("inv-88")
cust := CustomerID("c-12")

LoadInvoice(inv)                // fine
LoadInvoice(InvoiceID("inv-88")) // fine: the conversion is explicit, accept it
LoadInvoice(cust)               // compile error: CustomerID is not InvoiceID
LoadInvoice("inv-88")           // compiles: an untyped constant converts silently
```

Mind the last line. An untyped string constant is assignable to any named string type, so the
brand only blocks values that already carry a different type.

Good fits: IDs, opaque tokens, foreign keys, and units that share one base primitive.

Be realistic: nothing stops `InvoiceID(someCustomerString)`. For anything beyond an internal
identifier, the real protection is a **smart constructor**. A named type alone is a cheap brand;
pair it with a constructor when the guarantee must actually hold.

### Units

```go
type Seconds int64
type Milliseconds int64

func (m Milliseconds) AsSeconds() Seconds { return Seconds(m / 1000) }
```

`Milliseconds + Seconds` does not compile. You must convert on purpose.

## 2. Smart constructors with unexported fields

This is the most important pattern on the page. **Go has no Pydantic; this takes its place.**

```go
package billing

import (
    "errors"
    "regexp"
    "strings"
)

var (
    ErrInvalidEmail = errors.New("invalid email")
    mailShape       = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)
)

// Email holds a checked, lower-case address.
// Its zero value is not valid: build one with NewEmail.
type Email struct {
    addr string // unexported, so no other package can fill it in
}

func NewEmail(input string) (Email, error) {
    cleaned := strings.ToLower(strings.TrimSpace(input))
    if !mailShape.MatchString(cleaned) {
        return Email{}, ErrInvalidEmail
    }
    return Email{addr: cleaned}, nil
}

// String satisfies fmt.Stringer.
func (e Email) String() string { return e.addr }

// UnmarshalJSON is where wire input is parsed, strictly.
func (e *Email) UnmarshalJSON(raw []byte) error {
    n := len(raw)
    if n < 2 || raw[0] != '"' || raw[n-1] != '"' {
        return ErrInvalidEmail
    }
    checked, err := NewEmail(string(raw[1 : n-1]))
    if err != nil {
        return err
    }
    *e = checked
    return nil
}

// MarshalJSON keeps the JSON shape a plain string.
func (e Email) MarshalJSON() ([]byte, error) { return []byte(`"` + e.addr + `"`), nil }
```

What makes it hold:

- Outside package `billing`, `Email{addr: "x"}` does not compile, because `addr` is unexported.
- `NewEmail` is the only way to get a non-zero `Email`, and it validates.
- `UnmarshalJSON` sends wire data through the same constructor, so boundary parsing happens on
  its own.
- A parameter typed `Email` is *proof* of validity. No `if email == ""` checks inside.

Apply it to every domain value with invariants: emails, URLs, phone numbers, money amounts,
percentages, semver strings, IDs with a format, time ranges, anything you now check in three
places.

### The zero value

`Email{}` can still be written. Handle it by documenting it, and add an `IsValid()` method when one is needed (a zero check like the one below serves the same purpose):

```go
func (e Email) IsZero() bool { return e.addr == "" }
```

Or accept it: in correct code, no function that takes an `Email` ever sees the zero value, and
tests confirm that.

## 3. Sealed interfaces as sum types

Go has no sum types. The nearest thing is an interface with an **unexported method**, which only
types in the same package can implement. Dispatch with a `type switch`; the `exhaustive` linter
makes sure every variant is handled.

```go
package ledger

// Entry is closed: Issued | Paid | Voided.
// seal() is unexported, so no outside package can add a variant.
type Entry interface {
    seal()
    At() time.Time
}

type Issued struct {
    Invoice InvoiceID
    Amount  Cents
    When    time.Time
}

type Paid struct {
    Invoice InvoiceID
    Method  string
    When    time.Time
}

type Voided struct {
    Invoice InvoiceID
    Note    string
    When    time.Time
}

func (Issued) seal() {}
func (Paid) seal()   {}
func (Voided) seal() {}

func (x Issued) At() time.Time { return x.When }
func (x Paid) At() time.Time   { return x.When }
func (x Voided) At() time.Time { return x.When }
```

Using it:

```go
func Describe(entry ledger.Entry) string {
    switch v := entry.(type) {
    case ledger.Issued:
        return fmt.Sprintf("issued %s for %d", v.Invoice, v.Amount)
    case ledger.Paid:
        return fmt.Sprintf("paid %s via %s", v.Invoice, v.Method)
    case ledger.Voided:
        return fmt.Sprintf("voided %s: %s", v.Invoice, v.Note)
    default:
        panic(fmt.Sprintf("ledger: unhandled entry %T", v))
    }
}
```

The `default` panic plays the role of `assertNever` in TS or `assert_never` in Python. It can
only fire when someone adds a variant and forgets this switch.

### `exhaustive` is your compiler here

```yaml
# .golangci.yml
version: "2"
linters:
  enable: [exhaustive]
  settings:
    exhaustive:
      default-signifies-exhaustive: false
      check: [switch, mapliteral, typeswitch]
```

Add `ledger.Refunded` without touching `Describe` and lint fails. That is as close as Go gets to
Rust's exhaustive `match`. **It is mandatory.**

### Pitfalls

- The marker method MUST be unexported (`seal()`, never `Seal()`), or other packages can
  implement it.
- `*Issued` and `Issued` are different cases. Use value receivers with value cases, or pointer
  receivers with pointer cases. **Mixing them makes cases miss without any warning.**
- `interface{}` is not sealed: every type satisfies an empty method set. A sealed interface has
  at least its marker method.

## 4. Constrained generics

Available since Go 1.18. Use them for algorithms that really are generic, **not** to "accept
anything".

```go
import (
    "cmp"
    "strings"
)

// cmp.Ordered covers every ordered type: ints, floats, strings, ...
func Larger[T cmp.Ordered](x, y T) T {
    if x > y {
        return x
    }
    return y
}

// a constraint of your own
type Labeled interface{ String() string }

func JoinLabels[T Labeled](values []T, sep string) string {
    labels := make([]string, 0, len(values))
    for _, v := range values {
        labels = append(labels, v.String())
    }
    return strings.Join(labels, sep)
}
```

`cmp.Ordered` (Go 1.21+), `cmp.Compare` and the `slices` and `maps` packages handle the usual
cases, so you rarely write a constraint yourself.

### When generics are wrong

- "It should take several types, so I'll make it generic." Use an **interface**. Generics give
  parametric polymorphism (one body, many types). Interfaces give behavioural polymorphism
  (different bodies behind one contract).
- "I want to return `any`." Return a sealed interface and switch on it. Returning `any` from
  anything past a public API is an anti-pattern.

## 5. Type assertions: the guarded escape hatch

```go
issued := entry.(ledger.Issued) // wrong: panics when it is not Issued

if issued, ok := entry.(ledger.Issued); ok { // right: always the comma-ok form
    _ = issued
}

var pgErr *pgconn.PgError // for errors, use errors.As
if errors.As(err, &pgErr) {
    // pgErr is the pg error found in the chain
}
```

**`errcheck` and `errorlint` reject bare type assertions on `error` values.** Use `errors.As`;
see `references/go/error-handling.md`.

## 6. Pointers or values

The debate never ends. These rules hold up:

- **A type that contains a mutex is never copied.** Use `*T` everywhere.
- **For a large (over 64 bytes), read-only type, value or pointer is a measured choice.** Default
  to a pointer for large things.
- **Keep receivers consistent.** All methods of `T` take `T`, or all take `*T`. `staticcheck`
  flags mixed-receiver bugs.
- **`nil` pointer means absent; zero value means "not set yet".** Pick ONE convention per type and
  document it.

## 7. When `any` / `interface{}` is acceptable

In domain code, almost never. Allowed:

- Parsing JSON that is truly heterogeneous, and even then prefer `json.RawMessage` with targeted
  parsing.
- `fmt.Sprintf` arguments, where variadic `any` cannot be avoided.
- Internals of a generic container, behind the user-facing API.

The skill rejects `any` in handler, service and store signatures. A `func Process(msg any) error`
is a sealed interface that has not been written yet.

## Sources

- Alexis King, "Parse, don't validate": https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/
- exhaustive: https://github.com/nishanths/exhaustive
- Introduction to generics: https://go.dev/blog/intro-generics
- `cmp.Ordered`: https://pkg.go.dev/cmp
