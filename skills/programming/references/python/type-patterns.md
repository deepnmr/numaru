# Type Patterns

Make the type checker find bugs before the code runs.

## NewType: primitives that must not mix

The runtime value is the same type; the meaning differs, and the checker keeps the two apart.

```python
from typing import NewType

InvoiceId = NewType("InvoiceId", int)
CustomerId = NewType("CustomerId", int)
Iban = NewType("Iban", str)
Cents = NewType("Cents", int)
Euros = NewType("Euros", int)

def load_invoice(invoice_id: InvoiceId) -> Invoice: ...
def load_customer(customer_id: CustomerId) -> Customer: ...
def charge(amount: Cents) -> None: ...

inv = InvoiceId(7)
cust = CustomerId(7)

load_invoice(inv)    # fine
load_invoice(cust)   # error: CustomerId is not InvoiceId
load_invoice(7)      # error: int is not InvoiceId
charge(Euros(12))    # error
```

**Use it for** IDs, indices, keys and units: any pair where a swap would be a bug.
**Skip it for** short-lived local arithmetic, where a brand only adds noise and no safety.

## Final: constants that stay constant

Mark module-level constants so intent is visible. Assigning to them again fails the check.

```python
from typing import Final

REQUEST_TIMEOUT: Final = 30.0
RETRY_LIMIT: Final = 3
LEDGER_URL: Final = "https://ledger.example.com"

RETRY_LIMIT = 4  # error: Final cannot be reassigned
```

A value that changes while the program runs is not a constant. Pass it as a parameter or put it
in config.

## Type aliases: give complex types a name

Once a union or generic shows up twice, name it.

```python
# 3.12 and later
type Json = str | int | float | bool | None | list["Json"] | dict[str, "Json"]
type Handler = Callable[[Request], Awaitable[Response]]
type QueryParams = dict[str, str]

# Before 3.12
from typing import TypeAlias

Json: TypeAlias = str | int | float | bool | None | list["Json"] | dict[str, "Json"]
```

## StrEnum and IntEnum: closed sets

Any fixed group of known values becomes an enum. No string literals spread across the code.

```python
from enum import IntEnum, StrEnum, unique

@unique
class Priority(IntEnum):
    LOW = 1
    NORMAL = 5
    URGENT = 9

@unique
class Currency(StrEnum):
    EUR = "eur"
    USD = "usd"
    JPY = "jpy"

# GOOD
def convert(to: Currency) -> Decimal: ...

# BAD
def convert(to: str) -> Decimal: ...
```

Pick `StrEnum` when the values are stored or sent as strings (API, DB), `IntEnum` for numeric
codes, and plain `Enum` for labels with no meaningful value.

## Narrowing: let the checker follow the control flow

`is None`, `isinstance` and `match` narrow on their own. Rely on them rather than `cast`.

```python
def label(amount: int | str | None) -> str:
    if amount is None:
        return "free"
    # now int | str

    if isinstance(amount, int):
        return f"{amount} cents"
    # now str

    return amount.strip()
```

### TypeGuard: your own narrowing function

```python
from typing import TypeGuard

def looks_like_iban(text: str) -> TypeGuard[Iban]:
    return len(text) >= 15 and text[:2].isalpha()

def pay_out(target: str) -> None:
    if not looks_like_iban(target):
        raise InvalidIbanError(raw=target)
    # target is Iban here
    transfer(target)
```

### TypeIs (3.13 and later): narrowing in both branches

`TypeIs` is the stricter cousin of `TypeGuard`: it narrows in the `if` branch **and** in the
`else` branch.

```python
from typing import TypeIs

def is_int(value: int | str) -> TypeIs[int]:
    return isinstance(value, int)

def show(value: int | str) -> None:
    if is_int(value):
        print(value * 2)       # int
    else:
        print(value.lower())   # str
```

## Union syntax

Write `X | Y` every time. `Union[X, Y]` and `Optional[X]` are never used.

```python
# GOOD
def parse(raw: str | None) -> int | str: ...

# BAD
from typing import Optional, Union
def parse(raw: Optional[str]) -> Union[int, str]: ...
```

## References

- [typing.NewType](https://docs.python.org/3/library/typing.html#newtype)
- [typing.Final](https://docs.python.org/3/library/typing.html#typing.Final)
- [typing.TypeGuard](https://docs.python.org/3/library/typing.html#typing.TypeGuard)
- [PEP 604, `X | Y` unions](https://peps.python.org/pep-0604/)
- [PEP 742, TypeIs](https://peps.python.org/pep-0742/)
