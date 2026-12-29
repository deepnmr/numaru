# Error Handling

Typed errors, union returns, exhaustive `match` and safe resource handling.

## Errors carry data, not bare strings

An error type holds structured fields. `match` can take it apart, and callers can see exactly
which failures exist.

```python
from dataclasses import dataclass
from typing import NewType

InvoiceId = NewType("InvoiceId", int)

@dataclass(frozen=True, slots=True)
class InvoiceMissingError(Exception):
    invoice_id: InvoiceId

    def __str__(self) -> str:  # required, see below
        return f"invoice {self.invoice_id} does not exist"

@dataclass(frozen=True, slots=True)
class InvoiceLockedError(Exception):
    invoice_id: InvoiceId
    locked_by: str

    def __str__(self) -> str:
        return f"invoice {self.invoice_id} is locked by {self.locked_by}"
```

A dataclass exception **must** define `__str__`. The `@dataclass` decorator replaces
`Exception.__init__`, so `self.args` stays `()`; without `__str__` the message is an empty
string and logs and monitoring lose it.

```python
# GOOD
raise InvoiceMissingError(invoice_id=key)
raise InvoiceLockedError(invoice_id=key, locked_by="month-end job")

# BAD
raise ValueError("invoice not found")
raise ValueError("invoice locked")
```

## Union returns for expected failures

Failures you **expect** (not found, invalid input, permission denied) come back as part of a
union. Raise only for **unexpected** failures (network down, out of memory, corrupt data).

### Outcome types

```python
@dataclass(frozen=True, slots=True)
class Invoice:
    id: InvoiceId
    total_cents: int

@dataclass(frozen=True, slots=True)
class InvoiceMissing:
    id: InvoiceId

@dataclass(frozen=True, slots=True)
class AccessDenied:
    id: InvoiceId
    why: str

type FetchInvoiceResult = Invoice | InvoiceMissing | AccessDenied
```

### Handling every case

```python
from typing import assert_never

def summarize(outcome: FetchInvoiceResult) -> str:
    match outcome:
        case InvoiceMissing(id=key):
            return f"no invoice {key}"
        case AccessDenied(why=why):
            return f"refused: {why}"
        case Invoice(total_cents=cents):
            return f"total {cents} cents"
        case _ as unreachable:
            assert_never(unreachable)
```

With `assert_never` as the final arm, a new member of `FetchInvoiceResult` that nobody handles
becomes a type error. Nothing falls through silently.

### Union or exception?

**Rule of thumb:** if the caller is one or two levels away and **must** react, return a union.
If the failure should travel many layers up to a boundary, raise.

| Situation | Approach | Reason |
|---|---|---|
| Repository to service, caller handles it | union return (`Invoice \| InvoiceMissing`) | the caller is right there and has to cover both |
| Validation while parsing boundary input | typed exception with fields | travels up to the HTTP or CLI handler |
| Infrastructure failure (network, OOM) | exception | cannot be handled locally, has to propagate |
| Service to service, deep inside | typed exception | union boilerplate across many layers costs more than it gives |
| HTTP handler producing a response | catch exceptions, turn them into responses | the boundary catches and translates |

**Trade-off:** a union is the safest option because the checker forces handling, but it gets
noisy when every link in a chain has to `match`. When an error would pass through 3 or more
layers untouched, a typed exception is the better tool.

## Every match ends with assert_never

Close every `match` statement with `case _: assert_never(x)`. No exceptions.

```python
from enum import StrEnum
from typing import assert_never

class PaymentState(StrEnum):
    DRAFT = "draft"
    SENT = "sent"
    PAID = "paid"

def badge(state: PaymentState) -> str:
    match state:
        case PaymentState.DRAFT:
            return "editing"
        case PaymentState.SENT:
            return "awaiting payment"
        case PaymentState.PAID:
            return "settled"
        case _ as unreachable:
            assert_never(unreachable)
```

Add an enum member and the checker lists every `match` that must change.

## Context managers keep resources safe

Anything with `.close()`, `.shutdown()`, `.disconnect()` or `.release()` belongs in a `with`.

```python
# GOOD
from pathlib import Path

ledger = Path("ledger.csv").read_text()

# BAD
handle = open("ledger.csv")
ledger = handle.read()
handle.close()  # skipped on error or forgotten: leak
```

### Async resources

```python
import httpx2

async def fetch_invoices() -> list[Invoice]:
    async with httpx2.AsyncClient() as client:
        reply = await client.get("https://ledger.example.com/invoices")
        reply.raise_for_status()
        return [Invoice(**row) for row in reply.json()]
```

### Writing your own

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

@asynccontextmanager
async def open_ledger(dsn: str) -> AsyncIterator[Connection]:
    conn = await connect(dsn)
    try:
        yield conn
    finally:
        await conn.close()

async with open_ledger("postgres://...") as conn:
    await conn.execute("SELECT 1")
# the connection is closed at this point, always
```

## Exception hierarchies, when you do raise

Keep them flat and specific.

```python
class BillingError(Exception):
    """Root of every billing error."""

@dataclass(frozen=True, slots=True)
class DuplicateError(BillingError):
    entity: str
    field: str
    value: str

    def __str__(self) -> str:
        return f"{self.entity}.{self.field} {self.value!r} is taken"

@dataclass(frozen=True, slots=True)
class MissingError(BillingError):
    entity: str
    id: int

    def __str__(self) -> str:
        return f"no {self.entity} with id {self.id}"
```

Boundaries catch `BillingError`. Inner code catches a specific subclass only where it can do
something useful with it.

## References

- [typing.assert_never](https://docs.python.org/3/library/typing.html#typing.assert_never)
- [contextlib](https://docs.python.org/3/library/contextlib.html)
- [The match statement](https://docs.python.org/3/reference/compound_stmts.html#the-match-statement)
