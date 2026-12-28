# Web API stack: FastAPI, SQLAlchemy 2.x async, Postgres, Pydantic v2

This is the default stack for HTTP APIs. It is async from request to database, typed from request to database, and the OpenAPI schema comes out of the code.

## Layout

```
shopapi/
├── alembic.ini
├── pyproject.toml
├── migrations/
│   └── env.py
├── src/
│   └── shopapi/
│       ├── __init__.py
│       ├── config.py          # settings via pydantic-settings
│       ├── db.py              # engine, session factory, session dependency
│       ├── main.py            # app factory and lifespan
│       ├── models.py          # SQLAlchemy declarative tables
│       ├── schemas.py         # Pydantic input and output models
│       └── routers/
│           ├── __init__.py
│           └── orders.py
└── tests/
    ├── conftest.py
    └── test_orders.py
```

## Dependencies

```bash
uv add fastapi 'sqlalchemy[asyncio]>=2.0' asyncpg 'pydantic[email]>=2' pydantic-settings 'uvicorn[standard]' orjson
uv add --dev httpx pytest alembic
```

`orjson` is required. Create the app with `default_response_class=ORJSONResponse`. Responses typed as Pydantic models skip it, because Pydantic v2 `model_dump_json` is Rust already; plain `dict` and `list` returns get faster. For SSE or NDJSON, call `orjson.dumps(...)` on each chunk inside a `StreamingResponse`. The decision tree, flag list and benchmarks are in `references/python/orjson-stack.md`.

## Settings (`config.py`)

```python
from functools import lru_cache

from pydantic import Field, PostgresDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="SHOPAPI_")

    cors_origins: list[str] = Field(default_factory=list)
    database_url: PostgresDsn
    debug: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
```

Do not silence the type checker on `Settings()` with a `# type: ignore[call-arg]` and a comment saying the environment fills it in. That breaks the no-excuse rule. Declare real field defaults where a default makes sense and leave required fields required. In tests, build it as `Settings(_env_file=".env")` when needed; in production it reads the environment.

## Database (`db.py`)

```python
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine

from shopapi.config import get_settings


def build_engine() -> AsyncEngine:
    cfg = get_settings()
    return create_async_engine(str(cfg.database_url), echo=cfg.debug, pool_pre_ping=True)


engine = build_engine()
open_session = async_sessionmaker(engine, expire_on_commit=False)


async def session_dependency() -> AsyncIterator[AsyncSession]:
    async with open_session() as session:
        yield session


Db = Annotated[AsyncSession, Depends(session_dependency)]
```

`expire_on_commit=False` is required with FastAPI. Without it, reading an attribute after commit fires an implicit refresh, and under async that fails.

## Tables (`models.py`)

```python
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.orm import DeclarativeBase, Mapped, MappedAsDataclass, mapped_column


class Base(MappedAsDataclass, DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[int] = mapped_column(primary_key=True, init=False)
    reference: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    customer_email: Mapped[str] = mapped_column(String(255))
    total_cents: Mapped[int] = mapped_column(Integer)
    placed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        init=False,
        server_default=func.now(),
    )
```

With `MappedAsDataclass`, `Order(reference=..., customer_email=..., total_cents=...)` is a genuine dataclass constructor. `init=False` keeps database-generated columns (`id`, `placed_at`) out of `__init__`.

## API models (`schemas.py`)

```python
from datetime import datetime

from pydantic import ConfigDict, EmailStr, BaseModel


class OrderIn(BaseModel):
    reference: str
    customer_email: EmailStr
    total_cents: int


class OrderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)  # read straight from the ORM object

    id: int
    reference: str
    customer_email: EmailStr
    total_cents: int
    placed_at: datetime
```

Keep an input model (`*Create`, here `OrderIn`) and a separate output model (`*Read`, here `OrderOut`) for every resource. The ORM class is never the API model.

## Routes (`routers/orders.py`)

```python
from fastapi import status, APIRouter, HTTPException
from sqlalchemy import select

from shopapi.db import Db
from shopapi.models import Order
from shopapi.schemas import OrderIn, OrderOut

router = APIRouter(prefix="/orders", tags=["orders"])


@router.get("", response_model=list[OrderOut])
async def list_orders(db: Db, limit: int = 100) -> list[Order]:
    rows = await db.execute(select(Order).limit(limit))
    return list(rows.scalars().all())


@router.get("/{order_id}", response_model=OrderOut)
async def read_order(order_id: int, db: Db) -> Order:
    rows = await db.execute(select(Order).where(Order.id == order_id))
    found = rows.scalar_one_or_none()
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found")
    return found


@router.post("", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def place_order(body: OrderIn, db: Db) -> Order:
    order = Order(reference=body.reference, customer_email=body.customer_email, total_cents=body.total_cents)
    db.add(order)
    await db.commit()
    await db.refresh(order)
    return order
```

## App (`main.py`)

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import ORJSONResponse

from shopapi.config import get_settings
from shopapi.db import engine
from shopapi.routers import orders


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # before yield: warm the pool, check migrations, and so on
    yield
    # after yield: release the engine
    await engine.dispose()


def build_app() -> FastAPI:
    cfg = get_settings()
    app = FastAPI(
        debug=cfg.debug,
        default_response_class=ORJSONResponse,
        lifespan=lifespan,
        title="Shop API",
    )
    app.include_router(orders.router)
    return app


app = build_app()
```

Start it:

```bash
uv run uvicorn shopapi.main:app --host 0.0.0.0 --port 8000 --reload
```

## Migrations with Alembic (async template)

```bash
uv run alembic init -t async migrations
```

In `migrations/env.py`, point `target_metadata` at the models:

```python
from shopapi.models import Base

target_metadata = Base.metadata
```

Either put the async URL in `sqlalchemy.url` inside `alembic.ini`, or set it from `env.py`:

```python
from shopapi.config import get_settings

config.set_main_option("sqlalchemy.url", str(get_settings().database_url))
```

Create and apply a revision:

```bash
uv run alembic revision --autogenerate -m "create orders"
uv run alembic upgrade head
```

## Tests (`tests/test_orders.py`)

```python
import pytest
from httpx import ASGITransport, AsyncClient

from shopapi.main import app


@pytest.mark.anyio
async def test_order_round_trip() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(base_url="http://test", transport=transport) as api:
        made = await api.post(
            "/orders",
            json={"reference": "ORD-1", "customer_email": "buyer@example.com", "total_cents": 1950},
        )
        assert made.status_code == 201

        fetched = await api.get(f"/orders/{made.json()['id']}")
        assert fetched.status_code == 200
        assert fetched.json()["reference"] == "ORD-1"
```

Tests that hit the database need a real Postgres in CI (`testcontainers-python` or `docker-compose`), with migrations applied to a test schema. SQLite as a stand-in stops working the moment you use Postgres-only types such as `JSONB`, `tsvector` or arrays.

## Frequent mistakes

| Symptom or mistake | Remedy |
|---|---|
| `MissingGreenlet` when touching relationships after commit | session factory with `expire_on_commit=False` |
| Pool runs out under load | tune `pool_size` and `max_overflow` in `create_async_engine` |
| Pydantic v1 style (`class Config: orm_mode = True` inside the model) | v2 spells it `model_config = ConfigDict(from_attributes=True)` |
| ORM objects returned with no `response_model` | FastAPI still serialises them via `from_attributes=True`, but declare `response_model` so the OpenAPI schema is right |
| `await session.execute(...)` gives back a Sequence | wrap as `list(result.scalars().all())` to satisfy strict typing |
| `func.now()` producing a naive datetime | column as `DateTime(timezone=True)`, field as `Mapped[datetime]` with a UTC-aware default |

## Sources

- FastAPI: <https://fastapi.tiangolo.com>
- SQLAlchemy 2.x asyncio: <https://docs.sqlalchemy.org/en/20/orm/extensions/asyncio.html>
- SQLAlchemy `MappedAsDataclass`: <https://docs.sqlalchemy.org/en/20/orm/dataclasses.html>
- asyncpg: <https://magicstack.github.io/asyncpg/current/>
- Pydantic v2 migration guide: <https://docs.pydantic.dev/latest/migration/>
- Alembic with asyncio: <https://alembic.sqlalchemy.org/en/latest/cookbook.html#using-asyncio-with-alembic>
