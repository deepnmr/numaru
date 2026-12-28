# Default libraries per domain

One pick per domain for 2026, the reason, and a short usage example. The skill enforces these picks unless the project's `pyproject.toml` states a different choice explicitly.

## Command-line interfaces: typer

typer turns a function signature with type hints into a CLI. argparse takes about five times as much code, click does not read type hints, and fire relies on magic that falls apart in larger tools.

```python
import typer
from rich import print as rprint

cli = typer.Typer()


@cli.command()
def remind(invoice: str, times: int = 1, loud: bool = False) -> None:
    """Print a payment reminder `times` times."""
    text = f"INVOICE {invoice.upper()} IS DUE!" if loud else f"Invoice {invoice} is due."
    for _ in range(times):
        rprint(text)


if __name__ == "__main__":
    cli()
```

A script with one function can call `typer.run(main)` and skip creating `Typer()`. More commands are added with `@app.command()`.

## Terminal output: rich

rich renders tables, progress bars, highlighted source and tracebacks. Use it whenever the output has structure. Plain `print` is acceptable for non-interactive log lines, though even those usually read better through `rich.console.Console(stderr=True).log(...)`.

```python
from rich.console import Console
from rich.table import Table
from rich.traceback import install

install(show_locals=True)  # once, at process start: rich tracebacks

out = Console()
grid = Table(title="Invoices")
grid.add_column("Number", style="cyan")
grid.add_column("Customer", style="magenta")
grid.add_row("INV-7", "Acme")
out.print(grid)
```

## HTTP: [httpx2](https://github.com/pydantic/httpx2)

The successor HTTP client maintained by the Pydantic team. One package covers sync and async, speaks HTTP/2 natively, decodes brotli and zstd, and has real type stubs. It replaces `requests` (sync only), `aiohttp` (async only) and the original `httpx`.

Install it as `httpx2[http2,brotli,zstd]`. All three extras, every time, no exceptions.

Creating `httpx2.AsyncClient()` or `httpx2.Client()` bare is a bug. Build clients through the factory in `references/python/httpx2-optimization.md`, where every optimisation is on by default. The inline form looks like this:

```python
import socket

import httpx2

# Production baseline. Everything on, always.
POOL = httpx2.Limits(keepalive_expiry=30.0, max_connections=200, max_keepalive_connections=40)
BUDGET = httpx2.Timeout(connect=5.0, pool=10.0, read=30.0, write=10.0)
NODELAY: list[tuple[int, int, int]] = [(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)]

# async, the usual case
pipe = httpx2.AsyncHTTPTransport(http2=True, limits=POOL, retries=3, socket_options=NODELAY)
async with httpx2.AsyncClient(follow_redirects=True, timeout=BUDGET, transport=pipe) as api:
    reply = await api.get("https://billing.example.com/invoices")
    reply.raise_for_status()
    invoices = reply.json()

# sync
pipe_sync = httpx2.HTTPTransport(http2=True, limits=POOL, retries=3, socket_options=NODELAY)
with httpx2.Client(follow_redirects=True, timeout=BUDGET, transport=pipe_sync) as api:
    reply = api.get("https://billing.example.com/invoices")
    reply.raise_for_status()
    invoices = reply.json()
```

The full factories (`create_client()` and `create_async_client()`), the event hooks and the reasoning for each value are in `references/python/httpx2-optimization.md`. Read that file with `read` before writing any network code at all.

## JSON: stdlib `json` by default, `orjson` on hot paths

The stdlib `json` is fine for config files and code that runs rarely. Switch to `orjson` once JSON sits on a hot path: caches, queue payloads, streamed responses, structured logs, FastAPI endpoints that return raw `dict` or `list`.

```python
import orjson

# bytes come back, not str
blob: bytes = orjson.dumps(
    statement,
    option=orjson.OPT_NAIVE_UTC | orjson.OPT_SERIALIZE_DATACLASS | orjson.OPT_UTC_Z,
)
```

Important for 2026: in Pydantic v2, `model.model_dump_json()` runs on pydantic-core (Rust) and beats orjson with a `default=` bridge for model-shaped data. So: `model_dump_json()` for Pydantic models, orjson for the rest.

With FastAPI, write `app = FastAPI(default_response_class=ORJSONResponse)`. Responses typed as Pydantic models skip it, which is right because the Pydantic path is quicker. Raw `dict` and `list` returns are encoded by orjson.

`references/python/orjson-stack.md` has the decision tree, the flag reference, FastAPI wiring, Redis, queue and logging patterns, and the `model_dump_json()` versus orjson benchmark.

## Validation: pydantic v2

The v2 core is Rust and roughly 10x faster than v1. It is the standard validator at program boundaries. Apply it to:

- HTTP request and response models (FastAPI is built on it)
- configuration, with environment variables through `pydantic-settings`
- any data that comes in from outside the program

```python
from pydantic import BaseModel, EmailStr, Field, field_validator


class Customer(BaseModel):
    id: int = Field(ge=1)
    billing_email: EmailStr
    company: str = Field(min_length=1, max_length=100)
    credit_days: int | None = Field(default=None, ge=0, le=150)

    @field_validator("company")
    @classmethod
    def company_has_no_digits(cls, value: str) -> str:
        if any(ch.isdigit() for ch in value):
            raise ValueError("company must not contain digits")
        return value


# After validation the object can be trusted everywhere inside.
acme = Customer.model_validate({"id": 1, "billing_email": "ap@acme.test", "company": "Acme"})
print(acme.model_dump_json(indent=2))
```

A `@dataclass` is fine for records that never leave the program and need no validation. Anything that crosses a process boundary is a Pydantic model.

## Async: anyio

The full guide is `references/python/async-anyio.md`. In short:

```python
import anyio


async def settle(invoice: str) -> str:
    await anyio.sleep(0.1)
    return invoice


async def main() -> None:
    async with anyio.create_task_group() as group:
        for invoice in ("INV-1", "INV-2", "INV-3"):
            group.start_soon(settle, invoice)


anyio.run(main)
```

Never `import asyncio` in your own code. Third-party libraries may use asyncio internally; that is their business.

## Web framework: fastapi

An HTTP framework driven by type hints. Pydantic models turn into OpenAPI schemas without extra work.

```python
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI()


class NewInvoice(BaseModel):
    customer: str
    amount_cents: int


class Invoice(NewInvoice):
    id: int


@app.post("/invoices", response_model=Invoice)
async def create_invoice(body: NewInvoice) -> Invoice:
    return Invoice(id=1, **body.model_dump())
```

The complete stack with a database is in `references/python/fastapi-stack.md`.

## ORM: sqlalchemy 2.x async

SQLAlchemy 2.x has a proper async API at last. Use the current declarative `MappedAsDataclass` style with type annotations.

```python
from sqlalchemy import String
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, MappedAsDataclass, mapped_column


class Base(MappedAsDataclass, DeclarativeBase):
    pass


class Supplier(Base):
    __tablename__ = "suppliers"
    id: Mapped[int] = mapped_column(primary_key=True, init=False)
    contact_email: Mapped[str] = mapped_column(String(255), unique=True)
    title: Mapped[str] = mapped_column(String(100))


engine = create_async_engine("postgresql+asyncpg://localhost/shop")
open_session = async_sessionmaker(engine, expire_on_commit=False)
```

How it plugs into FastAPI: `references/python/fastapi-stack.md`.

## Database: postgres with asyncpg

New applications start on Postgres. SQLite is acceptable in tests and not acceptable in production.

asyncpg is the fastest Postgres driver for Python and works natively with SQLAlchemy 2.x async and with FastAPI's lifespan model. The URL form is `postgresql+asyncpg://user:pass@host:5432/db`.

Migrations use Alembic, with `[alembic.context]` set up for the async engine. Getting started is two commands:

```bash
uv add alembic
uv run alembic init -t async migrations
```

## TUI: textual

Full-screen, mouse-aware terminal apps in a mobile-like style, rendered by rich. See `references/python/textual-tui.md`.

## AI agents: pydantic-ai

The Pydantic team's agent framework. Strictly typed, structured output as a core feature, works with any model provider. See `references/python/pydantic-ai.md`.

## DataFrames: polars with numpy

Polars is 10-50x faster than pandas, has a real type system and evaluates lazily. numpy remains the array tool. See `references/python/data-processing.md`.

## Analytical SQL: duckdb

DuckDB is the SQL engine for analytics. It queries CSV, Parquet and JSON files without loading them, runs joins and aggregations 3-4x faster than Polars, and exchanges data with Polars through Arrow without copying. See `references/python/data-processing.md`.

## Tests: pytest

Bare `unittest` is tolerable for the stdlib itself; all other code uses pytest. Conventions:

- Files are named `test_*.py`, test functions `test_*`.
- Fixtures use `@pytest.fixture`. Async fixtures work with anyio: put `@pytest.fixture` on an async function and anyio's bundled pytest plugin (`pytest-anyio`) runs it.
- Parametrise with `@pytest.mark.parametrize`.
- Mark async tests with `@pytest.mark.anyio`, which anyio's pytest plugin provides.

```python
import anyio
import pytest


@pytest.fixture
def overdue_invoice() -> dict[str, str]:
    return {"number": "INV-9", "customer": "Acme"}


@pytest.mark.parametrize(("reminders", "expected"), [(1, "Due"), (2, "Due Due")])
def test_reminder_text(reminders: int, expected: str) -> None:
    assert " ".join(["Due"] * reminders) == expected


@pytest.mark.anyio
async def test_settle_yields() -> None:
    await anyio.sleep(0)
```

In `pyproject.toml`:

```toml
[tool.pytest.ini_options]
addopts = ["-ra", "--strict-config", "--strict-markers"]
minversion = "8.0"
testpaths = ["tests"]
```

## Settings: pydantic-settings

Reads environment variables and `.env` files into a Pydantic model. Scattered `os.environ.get(...)` calls are replaced by one typed object.

```python
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="SHOP_")

    api_key: str = Field(min_length=1)
    database_url: str
    debug: bool = False


settings = Settings()  # read at import; a missing required variable raises here
```

## Logging: stdlib logging with the rich handler

The stdlib `logging` module is fine. `rich.logging.RichHandler` makes its output readable.

```python
import logging

from rich.logging import RichHandler

logging.basicConfig(
    datefmt="[%X]",
    format="%(message)s",
    handlers=[RichHandler(rich_tracebacks=True, show_path=False)],
    level=logging.INFO,
)
logging.getLogger(__name__).info("ready")
```

For structured production logs, move to `structlog` (an extra dependency). Never write your own logging framework. More in `references/logging.md`.
