# Data Modeling

Choosing a container, shaping data, and why frozen is the default.

## Choosing, step by step

Walk the questions top to bottom and stop at the first yes.

```
1. A fixed set of named constants?            -> StrEnum / IntEnum
2. Only a brand on int, str or float?          -> NewType("X", base)
3. An interface ("can do X")?
     shape only, no shared code               -> Protocol
     method bodies shared by implementations  -> ABC
4. Crosses a trust boundary
   (user input, API, file, external DB)?      -> pydantic.BaseModel, frozen=True
                                                 (validates and serializes)
5. Must be a dict for JSON or **kwargs typing? -> TypedDict
6. Structured data with named fields?          -> @dataclass(frozen=True, slots=True)
7. A tuple whose positions mean something
   (x/y coordinate, DB row)?                  -> NamedTuple
none of these                                  -> a new type is probably not needed
```

## The containers

### dataclass: internal value object

The default for structured data inside the code base. No overhead, no framework tie-in.

```python
from dataclasses import dataclass
from typing import NewType

InvoiceId = NewType("InvoiceId", int)

@dataclass(frozen=True, slots=True)
class Money:
    cents: int
    currency: str

@dataclass(frozen=True, slots=True)
class Invoice:
    id: InvoiceId
    customer: str
    total: Money
```

Always `frozen=True, slots=True`. Make it mutable only when mutation is the documented job, and
mark that with `# noqa: MUTABLE_OK`.

### Pydantic BaseModel: guard at the trust boundary

For data entering or leaving the system. It validates on construction, serializes to JSON and
produces the OpenAPI schema.

```python
from pydantic import ConfigDict, EmailStr, BaseModel

class InvoiceView(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: int
    customer: str
    total_cents: int

class NewInvoiceBody(BaseModel):
    model_config = ConfigDict(frozen=True)

    customer: str
    billing_email: EmailStr
    total_cents: int
```

**Single rule:** trust boundary means Pydantic, anything else means dataclass. Do not pick
Pydantic for internal data out of convenience; validation has a real cost.

### TypedDict: a dict with a known shape

For values that have to remain a `dict` at run time: JSON blobs, `**kwargs`, third-party APIs
that want dicts.

```python
from typing import NotRequired, TypedDict

class MailOptions(TypedDict):
    sender: str
    reply_to: NotRequired[str]

def send_mail(to: str, options: MailOptions) -> None: ...

send_mail("ap@example.com", {"sender": "billing@example.com"})
```

### Protocol: structural interface

Means "anything with method X". No base class needed.

```python
from typing import Protocol

class Exportable(Protocol):
    def export(self) -> bytes: ...

class Archivable(Protocol):
    async def archive(self) -> None: ...

@dataclass(frozen=True, slots=True)
class CsvReport:
    body: str

    def export(self) -> bytes:
        return self.body.encode()

def upload(item: Exportable) -> None:
    store(item.export())  # CsvReport fits without inheriting anything
```

Interfaces default to Protocol. Use ABC only for shared method bodies.

### ABC: interface plus shared code

Only where a Protocol falls short.

```python
from abc import ABC, abstractmethod

class InvoiceStore(ABC):
    @abstractmethod
    async def find(self, key: InvoiceId) -> Invoice | None: ...

    @abstractmethod
    async def put(self, invoice: Invoice) -> None: ...

    async def require(self, key: InvoiceId) -> Invoice:
        found = await self.find(key)
        if found is None:
            raise InvoiceMissingError(invoice_id=key)
        return found
```

### NamedTuple: positional and named (rare)

Only when the tuple protocol (unpacking, indexing) is actually needed.

```python
from typing import NamedTuple

class LatLon(NamedTuple):
    lat: float
    lon: float

lat, lon = LatLon(48.1, 11.6)  # unpacks like a tuple
```

In 99 % of cases `@dataclass(frozen=True, slots=True)` is the better choice.

## Lookup table

| Case | Container | Reason |
|---|---|---|
| User input, API request or response | Pydantic `BaseModel` | validation, JSON Schema, serialization |
| DB row to Python via ORM | SQLAlchemy `Mapped[]` model | ORM integration, async session |
| Internal value object | `@dataclass(frozen=True, slots=True)` | no overhead, no validation required |
| Several outcomes of a function | union of frozen dataclasses | separate types that `match` can split |
| Dict shape for JSON or `**kwargs` | `TypedDict` | remains a dict at run time |
| Fixed constants | `StrEnum` / `IntEnum` | typo-proof, exhaustive `match` |
| Distinct primitive | `NewType("X", int)` | free at run time, exists only for the checker |
| Contract or capability | `Protocol` | structural, no inheritance |
| Contract with shared code | `ABC` | where Protocol is not enough |

## Feature matrix

| Aspect | dataclass | Pydantic | TypedDict | Protocol | NamedTuple | NewType | Enum |
|---|---|---|---|---|---|---|---|
| Validates | no | yes | no | no | no | no | no |
| JSON output | by hand | built in | is a dict | n/a | n/a | n/a | `.value` |
| Immutable | frozen=True | frozen=True | no (dict) | n/a | always | n/a | always |
| Run-time cost | near zero | validation | zero | zero | near zero | zero | near zero |
| Works with `match` | yes | yes | no | no | yes | no | yes |
| `slots` | yes | no | no | no | no | no | no |

## Parse, don't validate

Check once at the boundary. Past the boundary, the type itself proves the value is valid.

```python
# GOOD: turn the raw value into a typed one where it arrives
from typing import NewType

Iban = NewType("Iban", str)

def parse_iban(raw: str) -> Iban:
    compact = raw.replace(" ", "").upper()
    if len(compact) < 15 or not compact[:2].isalpha():
        raise InvalidIbanError(raw=raw)
    return Iban(compact)

# Everything later takes Iban, never a raw str
def schedule_payout(target: Iban) -> None: ...

# BAD: check, then keep passing the raw string along
def schedule_payout_raw(target: str) -> None:
    if len(target) < 15:
        raise ValueError("bad iban")
    # downstream code still sees a plain str
```

Pydantic does this for you: `EmailStr` is already a parsed type. Once the model exists, its
email field is valid and never needs another check.

## References

- [dataclasses](https://docs.python.org/3/library/dataclasses.html)
- [Pydantic v2](https://docs.pydantic.dev/latest/)
- [typing.Protocol](https://docs.python.org/3/library/typing.html#typing.Protocol)
- [typing.TypedDict](https://docs.python.org/3/library/typing.html#typing.TypedDict)
- [Alexis King, Parse, don't validate](https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/)
