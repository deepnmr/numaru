# Code smells

A smell is not a compile error. It is a sign that the structure needs a second look. When one fires, **stop and reconsider the design**, then do one of three things: fix it, decide that the `refactor` skill is needed, or write down a SPECIFIC reason for keeping it. "It's fine" is not a reason.

---

## Smell 1: files over 250 pure LOC

### Where 250 comes from

A 250-line file still fits on one screen of a 32-inch monitor at a 14pt font. A reviewer who has never memorized it can keep all of it in mind and notice a bug that spans several functions. At 500 lines that stops working; at 1000 lines nobody even tries. The limit is what one human reviewer can hold at once.

A file over the line usually means:

- it does more than one thing;
- several cohesive units were merged "to save a file";
- pure logic got fused with re-exports, barrels or orchestration;
- every later reader pays extra to find the part they need.

### Counting

```bash
# fast: drops blank lines and line comments
awk '!/^[[:space:]]*$/ && !/^[[:space:]]*(\/\/|#|--)/' <file> | wc -l

# exact, also handles block comments: read the "code" column
cloc --by-file <file>
```

### What to do

| Situation | Required action |
|---|---|
| You are **creating** a file that will pass 250 pure LOC | Split before the first commit. One cohesive unit per file, cut by responsibility. A barrel (`__init__.py`, `mod.rs`, `index.ts`) only re-exports; it never holds logic. |
| You are **editing** a file already past 250 and your change adds lines | Move the unit you are touching into its own file FIRST, then add the lines. The split belongs to this task, not to a follow-up nobody will do. |
| You are **reading** a file past 250 while building a feature | Name the smell in your reply, propose a concrete split, and ask the user whether to split now or keep it. |

### Escapes that do not count

- Counting blank lines and comments toward the limit. **Pure LOC is code lines only.**
- Cutting by size: `foo_1.py`, `module_part_A.rs`, `service-2.ts`. Cut by what each file does.
- Dump files: `utils.py`, `helpers.ts`, `common.py`, `shared.ts`, or `lib.rs` used as a logic bin.
- "It is generated." That only holds when the file sits in `dist/`, `target/` or `__generated__/`.
- "It is a test file with lots of cases." Split it per system under test or per cluster of behavior.
- "230 is close enough." A 230-line file that is about to grow is already at the limit. Split now.

### Real exceptions (rare, must be justified)

A file may stay above 250 pure LOC **only** when it is one of these:

- A unit that truly cannot be divided and has a single responsibility, such as a generated parser table or a state machine whose states share one closure. Mark it `// allow: SIZE_OK — <reason>`.
- A table of pure data: translation strings, an error code lookup, a color palette.

A bare `// allow: SIZE_OK` with no reason is slop in its own right.

### Split examples

#### Python, before: `invoice_service.py` at 405 pure LOC

```python
# invoice_service.py: five jobs in one module
class InvoiceStore: ...          # ~95 lines of SQLAlchemy access
class InvoiceRules: ...          # ~55 lines: Pydantic models and business checks
class PdfRenderer: ...           # ~45 lines wrapping the PDF library
class MailClient: ...            # ~50 lines around an httpx2 client
class InvoiceService: ...        # ~125 lines tying the four together
def _select_open(...): ...       # ~20 line query helper
def _render_subject(...): ...    # ~15 line formatting helper
```

#### Python, after: one responsibility per file

```
src/billing/invoices/
├── __init__.py      # barrel, re-exports InvoiceService only     (~5)
├── store.py         # InvoiceStore                                (~100)
├── rules.py         # InvoiceRules                                (~60)
├── pdf.py           # PdfRenderer                                 (~50)
├── delivery.py      # MailClient, named after its role           (~55)
├── service.py       # InvoiceService, the orchestrator            (~130)
└── _queries.py      # _select_open, private                       (~25)
```

#### Rust, before: `gateway.rs` at 375 pure LOC

```rust
// gateway.rs: four jobs in one module
pub struct Connection { ... }               // ~35 lines
impl Connection { ... }                     // ~95 lines of methods
pub struct Signer { ... }                   // ~25 lines
impl Signer { ... }                         // ~75 lines
pub struct Throttle { ... }                 // ~45 lines
impl Throttle { ... }                       // ~70 lines
fn parse_api_key_header(...) { ... }        // ~30 lines
```

#### Rust, after

```
src/gateway/
├── mod.rs          # re-exports Connection, Signer, Throttle      (~8)
├── connection.rs   # Connection and its impl                     (~130)
├── signer.rs       # Signer and its impl                         (~100)
├── throttle.rs     # Throttle and its impl                       (~115)
└── api_key.rs      # parse_api_key_header                        (~35)
```

#### TypeScript, before: `api/shipments.ts` at 505 pure LOC

```typescript
// api/shipments.ts: five jobs in one module
export const ShipmentSchema = z.object({ ... })   // ~30 lines
type Shipment = z.infer<typeof ShipmentSchema>
export class ShipmentStore { ... }                // ~110 lines
export class RateQuoter { ... }                   // ~125 lines
export class CustomsForm { ... }                  // ~90 lines
export class ShipmentService { ... }              // ~150 lines
```

#### TypeScript, after

```
src/shipments/
├── index.ts       # barrel                                        (~6)
├── schema.ts      # ShipmentSchema and the Shipment type          (~35)
├── store.ts       # ShipmentStore                                 (~115)
├── rates.ts       # RateQuoter                                    (~130)
├── customs.ts     # CustomsForm                                   (~95)
└── service.ts     # ShipmentService, the orchestrator             (~155)
```

---

## Smell 2: more than 3 parameters

### Where 3 comes from

Parameters are the contract between a function and every caller. Beyond 3 independent inputs the caller can no longer keep them straight, and the design usually has one of two faults:

1. **The function has too many jobs.** Make it two functions.
2. **Some parameters belong together.** Make them a typed struct or object that names a domain concept, not a bag of arguments.

### Disguises that are the same smell

Hiding the count does not fix the design. Each of these counts as more than 3 parameters: a dict or map, `**kwargs` or `...args`, and a throwaway "config" object of 6 or more fields whose only job is to carry what would otherwise be positional arguments. A real, reusable domain type such as `HttpClientConfig` is fine.

**Passing a dict or map:**

```python
# SMELL: half a dozen inputs hidden in one dict
def open_ticket(fields: dict[str, Any]) -> Ticket: ...
```

```typescript
// SMELL: an untyped bag of options
function openTicket(fields: Record<string, unknown>): Ticket { /* ... */ }
```

```go
// SMELL: a map in place of typed inputs
func OpenTicket(fields map[string]any) (*Ticket, error) { /* ... */ }
```

**Catch-all variadics or kwargs:**

```python
# SMELL: the real inputs disappear into kwargs
def schedule_reminder(customer: str, **kwargs) -> None: ...
```

```typescript
// SMELL: rest parameters so nothing has to be named
function scheduleReminder(customer: string, ...rest: unknown[]): void { /* ... */ }
```

**An options object that only wraps positional arguments:**

```python
# SMELL: a one-caller options object of 6+ fields that only wraps positional args
@dataclass
class RegisterVendorArgs:
    legal_name: str
    tax_number: str
    iban: str
    country: str
    category: str
    buyer_id: int

def register_vendor(args: RegisterVendorArgs) -> Vendor: ...
```

**An options object is fine** when it is a real domain concept, used from several call sites, with sensible defaults for most fields: `HttpClientConfig`, `DatabaseConnectionOptions`, `RetryPolicy`.

### The fix

Group the related inputs into typed value objects that carry a domain name.

```python
# CLEAN: three parameters, each one a concept
@dataclass(frozen=True)
class LegalEntity:
    legal_name: str
    tax_number: str
    country: str

@dataclass(frozen=True)
class Payout:
    iban: str
    category: str
    buyer_id: int

def register_vendor(entity: LegalEntity, payout: Payout, contact_email: str) -> Vendor: ...
```

```typescript
// CLEAN: Destination is a reusable domain type
interface Destination {
  readonly street: string;
  readonly city: string;
  readonly postcode: string;
  readonly country: string;
}

function bookShipment(account: AccountId, parcels: readonly Parcel[], to: Destination): Shipment { /* ... */ }
```

```go
// CLEAN: the struct means something in the domain
type Payout struct {
	IBAN     string
	Category string
	BuyerID  BuyerID
}

func RegisterVendor(entity LegalEntity, payout Payout, contactEmail string) (*Vendor, error) { /* ... */ }
```

If 4 or more inputs really are independent, justify it. The reason must say WHY they cannot be grouped; "the function needs all of them" is not a reason.

---

## Smell 3: re-checking a destructive action

### Why it is slop

A destructive call (delete, remove, clear, drop) is its own verification. If it returned without an error, the thing is gone. Querying again to "confirm" is:

1. **Dead code.** The check fails only if the operation is broken, and then the operation is what needs fixing, not its caller.
2. **Misleading.** The next reader, human or model, learns that the operation cannot be trusted.
3. **Wasted work.** One more round trip to the database, the filesystem or the data structure.

This is a signature of AI-written defensive bloat: models produce it because it looks thorough, not because it is correct. **Spot it and delete it.**

### Examples

```python
# SLOP: the ORM already guarantees the row is gone
session.delete(invoice)
session.commit()
leftover = session.query(Invoice).filter_by(id=invoice.id).first()
assert leftover is None

# CLEAN
session.delete(invoice)
session.commit()
```

```typescript
// SLOP: filter() cannot leave the item behind
cart = cart.filter((line) => line.sku !== sku);
if (cart.some((line) => line.sku === sku)) {
  throw new Error("line still in cart");
}

// CLEAN
cart = cart.filter((line) => line.sku !== sku);
```

```go
// SLOP: a SELECT to prove the DELETE worked
if _, err := db.ExecContext(ctx, "DELETE FROM invoices WHERE id = $1", invoiceID); err != nil {
	return err
}
var found int64
if err := db.QueryRowContext(ctx, "SELECT id FROM invoices WHERE id = $1", invoiceID).Scan(&found); !errors.Is(err, sql.ErrNoRows) {
	return fmt.Errorf("invoice still present after delete")
}

// CLEAN
if _, err := db.ExecContext(ctx, "DELETE FROM invoices WHERE id = $1", invoiceID); err != nil {
	return err
}
```

```rust
// SLOP: HashMap::remove does not need a second opinion
sessions.remove(&session_id);
if sessions.contains_key(&session_id) {
    panic!("session survived removal");
}

// CLEAN
sessions.remove(&session_id);
```

### The same defect in other forms

- Calling a **setter**, then the **getter**, to "confirm" the new value.
- **Writing** a file, then **reading** it back to "verify" it.
- **Inserting** a row, then **SELECT-ing** it to "confirm" the insert.
- **Pushing** onto an array, then checking that `.length` went up by one.
- **Assigning** a variable, then asserting it equals what was just assigned.

**The contract of the operation is the verification.** If its return value cannot be trusted, the bug is in the operation. Fix it there, not at each call site.

---

## Smell 4: negative names and conditions

### Why the positive form wins

Each negation makes the reader flip the meaning in their head. One flip is tolerable. Two, as in `if !isNotReady`, turn the line into a puzzle. Code that names things negatively by habit piles up double and triple negations that no reviewer can check with confidence.

The positive form reads the way the intent runs: "is it ready?", not "is it not not-ready?".

### Names

| Negative (smell) | Positive (clean) |
|---|---|
| `isNotValid` | `isValid`, with the branch flipped |
| `isDisabled` | `isEnabled` |
| `noErrors` | `isClean` or `errorsResolved` |
| `notFound` | `found`, with the branch flipped |
| `isNotEmpty` | `hasItems` or `isPopulated` |
| `missingAuth` | `hasAuth` or `isAuthenticated` |
| `cannotProceed` | `canProceed`, with the branch flipped |

Name the quality you care about being **present**, not its opposite being absent.

### Conditions

```python
# SMELL: not + a negative name
if not is_expired(coupon):
    apply_discount()

# CLEAN: one positive question
if is_active(coupon):
    apply_discount()
```

```typescript
// SMELL: negating a negative flag
if (!account.isNotConfirmed) {
  unlockCheckout();
}

// CLEAN: positive name, checked directly
if (account.isConfirmed) {
  unlockCheckout();
}
```

```go
// SMELL: inverting a Disable flag
if !cfg.DisableMetrics {
	metrics.Start()
}

// CLEAN: an Enabled flag
if cfg.MetricsEnabled {
	metrics.Start()
}
```

```rust
// SMELL: not + skip
if !skip_checksum {
    verify_checksum(&chunk)?;
}

// CLEAN: a positive gate
if verify_checksums {
    verify_checksum(&chunk)?;
}
```

### When negation is right

- **Guard clauses and early returns:** `if !authorized { return Err(...) }`. Rejecting the bad case is exactly what the code means.
- **Filtering out:** `items.filter(|x| !x.is_expired())`. The negation states the keep-or-drop choice directly.
- **Names of error states:** `Error`, `Failed`, `Timeout` are negative by nature. Do not wrap them in something like `isSuccessAbsent`.

Negation is not banned. The rule: **when you can name either the presence or the absence, name the presence**, and let the branch follow from the name, not the other way round.
