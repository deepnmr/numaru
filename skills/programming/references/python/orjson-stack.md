# orjson: when it pays and how to wire it in

`orjson` is the quickest JSON package on PyPI. It is implemented in Rust. Compared with the stdlib `json` it encodes 6-11x faster and decodes 1.5-4x faster. It also handles types the stdlib rejects: `datetime`, `date`, `UUID`, `numpy` arrays, `dataclass` instances, and Pydantic models through a short bridge.

Many projects do not need it. Section 1 tells you whether yours does.

## 1. Should this project use orjson?

```
JSON encode/decode on a hot path?
  no  -> keep stdlib json, done.
  yes -> continue.

FastAPI project?
  yes:
    Is the response body a Pydantic v2 model?
      yes -> keep FastAPI's default response. It already goes through
             pydantic-core (Rust); orjson adds nothing here.
             Only non-Pydantic responses get orjson.
      no  -> ORJSONResponse for endpoints that return dicts, lists
             or other loose structures.
  no -> continue.

Encoding Pydantic v2 models over and over?
  yes -> model.model_dump_json(). It is pydantic-core (Rust), lands within
         about 10% of orjson on the same data, and keeps every Pydantic
         feature (computed fields, aliases, validators).
  no  -> continue.

Encoding dicts, lists, dataclasses, datetime or UUID?
  yes -> orjson.
  no  -> stdlib json.
```

The key point for 2026: Pydantic v2 `model_dump_json()` means responses shaped by Pydantic models do not need orjson any more. Use orjson where data still travels as `dict`, `list` or `dataclass`.

## 2. Install

```toml
# pyproject.toml
dependencies = ["orjson>=3.10"]
```

Prebuilt wheels exist for every major CPython release on macOS, Linux (glibc and musl), Windows and ARM64. Nothing compiles at install time.

## 3. The basics

```python
from datetime import UTC, datetime

import orjson

blob: bytes = orjson.dumps({"invoice": "INV-7", "issued": datetime.now(UTC)})  # bytes out
invoice = orjson.loads(blob)
```

Two facts to keep in mind:

1. `orjson.dumps` gives back `bytes`. The stdlib `json.dumps` gives back `str`. This is intended: sockets, binary files and HTTP bodies take bytes, and skipping the str round trip is part of why it is fast.
2. There is no `indent` parameter. Pretty output exists only as `OPT_INDENT_2`, which is fixed at two spaces. Any other indentation means stdlib `json`.

## 4. Flags worth knowing

```python
import orjson

PROD_FLAGS = (
    orjson.OPT_NAIVE_UTC                # read naive datetimes as UTC (do this)
    | orjson.OPT_NON_STR_KEYS           # permit int, UUID, datetime dict keys
    | orjson.OPT_SERIALIZE_DATACLASS    # encode @dataclass objects
    | orjson.OPT_SERIALIZE_NUMPY        # encode numpy arrays directly
    | orjson.OPT_UTC_Z                  # write "Z" rather than "+00:00"
    # | orjson.OPT_SORT_KEYS            # add only when output must be deterministic
    # | orjson.OPT_INDENT_2             # add only for humans; costs speed
)
blob = orjson.dumps(shipment, option=PROD_FLAGS)
```

orjson emits strict, spec-conforming JSON unless told otherwise, which is why every flag is opt-in.

The set above is a good production baseline for application code. Pairing `OPT_NAIVE_UTC` with `OPT_UTC_Z` matters most: the result is RFC 3339 timestamps, which any parser reads.

## 5. With FastAPI

### 5.1 Older approach: `ORJSONResponse`

```python
from fastapi import FastAPI
from fastapi.responses import ORJSONResponse

app = FastAPI(default_response_class=ORJSONResponse)


@app.get("/shipments")
async def shipments() -> dict[str, list[dict[str, int]]]:
    return {"shipments": [{"id": n, "boxes": n * 3} for n in range(1000)]}
```

Setting `default_response_class=ORJSONResponse` replaces the app-wide JSON encoder for response bodies only. Request bodies are still parsed by Pydantic.

### 5.2 How it really behaves with Pydantic v2

On FastAPI 0.100 or newer with Pydantic v2:

- A response annotated with a Pydantic model is encoded by `model_dump_json()`. orjson is skipped even when `ORJSONResponse` is the default class, because the Pydantic encoder is Rust already.
- A response that is a plain `dict`, `list` or other Python object does go through `ORJSONResponse`, and that saves real time.

The measurements in `tiangolo/fastapi#11728` (April 2024) put `model_dump_json()` about 10-15% ahead of `ORJSONResponse` plus `model_dump()` for model-shaped data. Results depend on the data shape. For APIs that mix both kinds, keep `ORJSONResponse` as the default and let typed responses take the Pydantic path.

### 5.3 Setup to use

```python
from fastapi import FastAPI
from fastapi.responses import ORJSONResponse

# dict/list returns get orjson; model-typed returns stay on pydantic-core.
app = FastAPI(default_response_class=ORJSONResponse)
```

Never unwrap a model by hand into `ORJSONResponse`:

```python
# Wrong: forces an extra dict step and skips Pydantic's fast encoder.
@app.get("/invoices/{number}", response_class=ORJSONResponse)
async def invoice_slow(number: int) -> ORJSONResponse:
    found = await load_invoice(number)
    return ORJSONResponse(content=found.model_dump())


# Right: return the model and let FastAPI encode it.
@app.get("/invoices/{number}")
async def invoice(number: int) -> Invoice:
    return await load_invoice(number)
```

### 5.4 Streaming

`ORJSONResponse` holds the whole body in memory before sending. For SSE, NDJSON or chunked JSON, use `StreamingResponse` and encode each chunk with `orjson.dumps`:

```python
import orjson
from fastapi.responses import StreamingResponse


async def ledger_lines():
    async for entry in read_ledger():
        yield orjson.dumps(entry) + b"\n"


@app.get("/ledger.ndjson")
async def ledger():
    return StreamingResponse(ledger_lines(), media_type="application/x-ndjson")
```

This is orjson's best case: encoding chunk by chunk in a tight loop with nothing buffered.

## 6. With Pydantic v2 outside FastAPI

```python
from datetime import UTC, datetime

import orjson
from pydantic import BaseModel


class Invoice(BaseModel):
    number: int
    customer: str
    issued: datetime


inv = Invoice(number=7, customer="acme", issued=datetime.now(UTC))

# Default choice: Pydantic's own Rust encoder.
# In 2026 about 1.2x faster than orjson on this data, and it honours aliases,
# computed fields, json_schema_extra and the rest.
blob: bytes = inv.model_dump_json().encode()

# Fallback: orjson with a bridge, for containers Pydantic does not own,
# e.g. a list of plain dicts where some values happen to be models.
blob = orjson.dumps(inv, default=lambda o: o.model_dump() if isinstance(o, BaseModel) else None)
```

To encode a single model, `model_dump_json()` is both faster and complete. Use orjson only at the container level, where a dict holds values of mixed types.

### The `default=` hook: one place for every extra type

```python
from decimal import Decimal

import orjson
from pydantic import BaseModel


def _fallback(value):
    if isinstance(value, set):
        return list(value)
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, BaseModel):
        return value.model_dump()
    raise TypeError(f"orjson: no rule for {type(value).__name__}")


orjson.dumps(batch, default=_fallback, option=orjson.OPT_NAIVE_UTC | orjson.OPT_UTC_Z)
```

orjson calls the hook once for each type it does not know and then caches that path, so later calls cost next to nothing.

## 7. Where orjson clearly wins: caches, queues, logs

No Pydantic sits in these loops, so the speedup is fully visible.

### Redis cache

```python
import orjson
import redis.asyncio as redis

store = redis.from_url("redis://localhost")


async def cache_get(key: str) -> dict | None:
    hit = await store.get(key)
    return orjson.loads(hit) if hit else None


async def cache_put(key: str, value: dict) -> None:
    await store.set(key, orjson.dumps(value), ex=3600)
```

For typical cache values the encode step is about 5-10x cheaper than with stdlib `json`. Multiply that by the request rate.

### Task queue payloads (Celery, RQ, dramatiq)

```python
import orjson
from kombu.serialization import register


def _encode(task_body):
    return orjson.dumps(task_body, option=orjson.OPT_NAIVE_UTC | orjson.OPT_UTC_Z).decode()


register(
    "orjson",
    _encode,
    orjson.loads,
    content_encoding="utf-8",
    content_type="application/x-orjson",
)
```

The same gain applies to every task that is encoded or decoded.

### Structured logs (structlog or a custom slog)

```python
import orjson
import structlog

structlog.configure(
    processors=[
        structlog.processors.add_log_level,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.JSONRenderer(serializer=orjson.dumps),
    ],
)
```

`JSONRenderer` takes any callable as serializer, and orjson is the natural pick. Logging is a hot path: each info-level line gets roughly 5x cheaper to render.

## 8. Traps

### Output is bytes

```python
# Fails with TypeError: str + bytes.
log.info("body: " + orjson.dumps(order))

# Works.
log.info("body: %s", orjson.dumps(order).decode())
log.info("body: %s", orjson.dumps(order))  # the formatter can take bytes too
```

### No `cls=`

orjson only knows `default=`. If you have a stdlib `JSONEncoder` subclass, move its `default()` method into a plain function and pass that.

### `dict` and `list` subclasses are rejected

```python
import json

class FrozenMap(dict): ...
fm = FrozenMap({"sku": "A-1"})

json.dumps(fm)                                            # fine: stdlib accepts subclasses
orjson.dumps(fm)                                          # TypeError: orjson is strict on purpose
orjson.dumps(fm, option=orjson.OPT_PASSTHROUGH_SUBCLASS)  # now default= receives it
```

Turn on `OPT_PASSTHROUGH_SUBCLASS` and handle the subclass in `default=`. The strictness is deliberate: it discourages subclasses that silently break in other places.

### Very large integers

The safe-integer ceiling for IEEE-754 doubles is 2^53 - 1; past that, JavaScript cannot round-trip a number. orjson can enforce that limit when you ask:

```python
orjson.dumps(big_number)                                  # default: written as a JSON number
orjson.dumps(big_number, option=orjson.OPT_STRICT_INTEGER) # raises past 2^53 - 1
# JS clients lose precision above 2^53; send such values as strings.
```

With the strict flag it is tighter than stdlib `json`, which writes integers of any size without complaint.

### Naive datetimes

Without flags, orjson reads a naive `datetime` as local system time, which is almost never intended. Always set `OPT_NAIVE_UTC` so naive values count as UTC, or better, use timezone-aware datetimes throughout.

## 9. Numbers

Averages for 2024-2026 from `tiangolo/fastapi#11728` and orjson's own benchmarks, Python 3.13 on current x86_64. Speed is relative to stdlib `json`:

| Data | stdlib `json` | `orjson` | Pydantic v2 `model_dump_json()` |
|---|---|---|---|
| dict with 100 fields | 1.0x | **8x** | n/a |
| list of 10k dicts | 1.0x | **11x** | n/a |
| model with 20 fields | 1.0x, after `model_dump()` | 5x via the `default=` bridge | **6x** |
| many datetimes | 1.0x, after manual ISO conversion | **9x** | 6x |
| numpy array, 1M floats | not possible without manual conversion | **20x** against json plus `tolist()` | n/a |

What follows from the table:

- Raw dicts, lists and datetimes: orjson is far ahead.
- Pydantic models: `model_dump_json()` already beats orjson with a bridge.
- numpy: orjson is the only reasonable option.

On a real FastAPI service with mixed responses, the measured gain is usually a 5-15% drop in p99 latency. That is worth one line: `default_response_class=ORJSONResponse`.

## 10. When to skip orjson

- Small codebase, JSON is not a bottleneck, and nobody has measured a speed problem.
- The code relies on stdlib `cls=` or on its loose acceptance of non-standard input (NaN, Infinity, comments).
- You need pretty output with an indent other than two spaces.
- You need pure Python (MicroPython, platforms without wheels). orjson is a compiled Rust extension.

Otherwise, a dependency that makes encoding 5-10x faster at no cost is nearly always worth adding. The list above is the "nearly".

## Sources

- orjson: https://github.com/ijl/orjson
- Pydantic v2 `model_dump_json`: https://docs.pydantic.dev/latest/concepts/serialization/#modelmodel_dump_json
- FastAPI `ORJSONResponse`: https://fastapi.tiangolo.com/advanced/custom-response/#use-orjsonresponse
- FastAPI + orjson versus Pydantic v2 benchmark: https://github.com/fastapi/fastapi/discussions/11728
- structlog `JSONRenderer`: https://www.structlog.org/en/stable/api.html#structlog.processors.JSONRenderer
