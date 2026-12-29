# Python

Current Python with strict types, a fixed stack and correct async.

## Mindset

Treat the type checker as the compiler. Shape the types so an invalid state cannot be built.
Parse input where it enters. Own every resource explicitly. Each function states a contract and
the type system holds it to that contract.

## Hard rules

The choices below are made on purpose for this stack. Breaking one is a defect, not a matter of
taste.

### Toolchain

| Job | Pick | Not allowed |
|---|---|---|
| Packages | `uv` | pip, poetry, conda, pipenv |
| Types | `basedpyright` with `typeCheckingMode = "all"` | pyright, mypy |
| Lint and format | `ruff` with `select = ["ALL"]` | flake8, black, isort, autopep8 |
| Async | `anyio` | `import asyncio` |
| Tabular data | `polars` + `duckdb` + `numpy` | pandas |
| Web | FastAPI + Pydantic v2 | Flask, Django REST |
| ORM | SQLAlchemy 2.x, async | Django ORM, Tortoise |
| HTTP client | [`httpx2`](https://github.com/pydantic/httpx2) | requests, aiohttp, httpx |
| Tests | `pytest` | unittest |
| CLI | `typer`, plus `rich` for output | argparse / click / fire |

### Iron list (14 rules)

1. **Immutable first.** Write `@dataclass(frozen=True, slots=True)`; on Pydantic models set
   `model_config = ConfigDict(frozen=True)`. Allow mutation only when mutating is the stated job
   of the type.
2. **A value has the type of what it is.** IDs are branded, for example
   `OrderId = NewType("OrderId", int)`, and a bare `int` is never handed over in their place. Money
   is `Decimal`, a moment is a `datetime` with its time zone, a duration `timedelta`, a file or
   folder `Path`, a closed set of words `StrEnum` or `Literal`.
3. **`match` for variants, `if` for booleans.** Discriminating on a type (`isinstance`), an enum
   member or a literal variant with `if/elif/else` is **never** allowed; `match/case` is
   required, without exception. The last arm is **always** `case unreachable:
   assert_never(unreachable)`. `case _: pass` and `case _: raise ValueError` are banned because
   they hide variants added later. Plain `if/else` stays fine for boolean tests, range checks
   and predicate calls that do not pick a variant. Examples follow below.
4. **Protocol before ABC.** Interfaces are `typing.Protocol`. Reach for ABC only when subclasses
   must share method bodies.
5. **No bare dicts at signatures.** Parameters and return values are `TypedDict`, dataclass or
   Pydantic model. A throwaway dict inside a function body is fine. Generic types name their
   content (`list[Order]`, never bare `list`); parameters ask for the least they need, such as
   `Sequence`, `Mapping` or `Iterable` from `collections.abc`.
6. **Parse, don't validate.** A constructor either yields a typed object or raises. Unchecked
   data never travels further down the call stack.
7. **Errors carry types.** Errors are exceptions or dataclasses with typed fields; a bare-string
   `raise ValueError("...")` is never acceptable. Return a union when the caller sits one or two
   levels up and has to deal with the result (repository to service). Raise when the failure
   should climb many layers to a boundary handler (service to HTTP handler).
8. **`Final` on constants.** Module-level constants are annotated `Final`. A mutable module
   global is a smell.
9. **None is spelled out.** Write `-> X | None`. A function whose signature leaves out `None`
   never returns it.
10. **Resources live in context managers.** Files, DB connections, HTTP clients, locks. No hand
    written `.close()`.
11. **No `Any`, no `object`.** Neither may appear as an annotation. `object` throws away all
    structure: no attribute is callable and nothing narrows. Use a `Protocol` (structural), a
    `TypeVar` (generic pass-through), an explicit union (known cases) or a `TypedDict` (dict
    shape).
12. **No `cast`.** `cast()` is banned; fix the type design instead.
13. **No `type: ignore`.** Repair the type error. The checker is right and the code is wrong.
14. **No broad except.** `except Exception` and `except BaseException` are banned. Catch the
    **specific** exception you expect; a wide catch makes `KeyError`, `AttributeError` and
    `TypeError` disappear without a trace. A real catch-all is allowed only at a top-level
    boundary (CLI entry point, HTTP handler), marked `# noqa: BROAD_EXCEPT_OK` on the line of
    the `except`, and it must log and re-raise.

### Types and safety

- basedpyright runs with `typeCheckingMode = "all"`. Every function, internal ones too,
  annotates all parameters and the return type.
- ruff runs with `select = ["ALL"]`. Adjust single rules per project in `pyproject.toml`; never
  switch off the strict baseline as a whole.
- Each new function gets a docstring, unless its name and signature already say everything
  (such as `def total_price(net: Decimal, tax: Decimal) -> Decimal:`).
- Unions use PEP 604 `X | Y`. `Union[X, Y]` and `Optional[X]` are never used.

### The trouble with `object`

`object` looks safe because it is the top type, yet it offers **no** narrowing and **no**
attributes. `Any` is at least honest that the boundary has no types.

```python
# BANNED
def handle(payload: object) -> object: ...
def persist(rows: list[object]) -> None: ...
cache: dict[str, object] = {}

# GOOD: explicit union when the cases are known
def load(source: str | bytes) -> Invoice: ...

# GOOD: TypeVar when the value only passes through
def head[T](seq: Sequence[T]) -> T: ...
def same[T](value: T) -> T: ...

# GOOD: Protocol describes the shape that is needed
class Encodable(Protocol):
    def encode(self) -> bytes: ...
def handle(payload: Encodable) -> HandleResult: ...
```

### The trouble with `if/elif` over variants

A chain of `if/elif/else` on types, enum members or literals has no exhaustiveness check. Add a
new case and nothing complains. `match/case` closed by `assert_never` does complain.

```python
# BANNED: isinstance chain
if isinstance(msg, Paid):
    settle(msg.amount)
elif isinstance(msg, Refunded):
    reverse(msg.reference)
else:
    raise ValueError(f"unexpected {msg}")  # blows up only at run time

# BANNED: enum chain
if state == OrderState.OPEN:
    reserve_stock()
elif state == OrderState.SHIPPED:
    notify_customer()
elif state == OrderState.CANCELLED:
    release_stock()

# BANNED: match with a swallowing default
match msg:
    case Paid(amount): settle(amount)
    case _: pass

# GOOD: exhaustive match over classes
match msg:
    case Refunded(reference=ref):
        reverse(ref)
    case Paid(amount=amount):
        settle(amount)
    case unreachable:
        assert_never(unreachable)

# GOOD: exhaustive match over an enum
match state:
    case OrderState.OPEN:      reserve_stock()
    case OrderState.SHIPPED:   notify_customer()
    case OrderState.CANCELLED: release_stock()
    case unreachable:          assert_never(unreachable)
```

Boolean conditions and range checks are not variant picks, so `if/else` is right there:

```python
# FINE: a plain boolean
if balance >= minimum:
    approve()
else:
    decline()
```

### The trouble with broad `except`

`except Exception` traps **every** non-system exception: `KeyError`, `TypeError`,
`AttributeError` and `ValueError` all vanish, together with the traceback that would point at
the bug. The cure is always to name the exception you are prepared for.

```python
# BANNED: hides bugs
try:
    quote = rates.lookup(currency)
except Exception as exc:
    log.error(exc)
    return None

# BANNED: catch and drop
try:
    decode(blob)
except Exception:
    pass

# GOOD: name what you expect
try:
    quote = rates.lookup(currency)
except httpx2.ConnectError:
    raise UpstreamDownError(service="rates") from None
except httpx2.HTTPStatusError as exc:
    log.error("rates %d: %s", exc.response.status_code, exc.request.url)
    return None

# GOOD: the top-level boundary, the only place a wide catch is allowed
def main() -> int:
    try:
        return serve()
    except Exception:  # noqa: BROAD_EXCEPT_OK
        log.exception("unhandled failure")
        raise
```

### Async

- `import asyncio` is **banned**; write `import anyio`.
- Background work goes into `anyio.create_task_group`. No fire-and-forget through
  `asyncio.create_task`.
- Limit concurrency with `anyio.CapacityLimiter`, not `asyncio.Semaphore`.
- For the full set of patterns, read `references/python/async-anyio.md` before writing async
  code.

### Threads and processes

- Work that waits (files, a blocking library) goes to a `ThreadPoolExecutor`, work that computes to
  a `ProcessPoolExecutor`. Open either with `with` and always say `max_workers`.
- Never block the event loop: `anyio.to_thread.run_sync(work, limiter=limiter)` for waiting,
  `anyio.to_process.run_sync` for computing.
- Every wait has a limit: `future.result(timeout=...)` or `anyio.fail_after(...)`. A thread goes on
  after its limit, only a process can be ended; what must be stoppable belongs in a process.
- A process gets functions of a module and plain data, since both are pickled. Create the pool with
  `mp_context=multiprocessing.get_context("spawn")` (a fork of a program with threads can hang) and
  keep the start of the program behind `if __name__ == "__main__":`.

### Picking a data container

Every model field is annotated. Public APIs carry no `Any` and no untyped dicts. Data work uses
`polars` + `duckdb`; pandas is never the answer in this stack.

| Case | Container |
|---|---|
| User input, API request or response | Pydantic `BaseModel` with `frozen=True` |
| Internal value object without I/O | `@dataclass(frozen=True, slots=True)` |
| Function with several outcomes | union of frozen dataclasses, consumed by `match` |
| Dict shape for JSON or `**kwargs` | `TypedDict` |
| Fixed set of constants | `StrEnum` / `IntEnum` |
| Distinct primitive (OrderId vs InvoiceId) | `NewType` |
| Contract or capability | `Protocol` |
| Contract with shared code | `ABC` |
| SQLAlchemy ORM model | `Mapped[]`, mutable by nature, `# noqa: MUTABLE_OK` |
| Settings from environment variables | `pydantic-settings` `BaseSettings` |

**Single rule:** data that crosses a trust boundary is Pydantic; all other data is a dataclass.

The full flowchart and comparison matrix are in `references/python/data-modeling.md`.

### Where `frozen=True` is waived

- **ORM models.** SQLAlchemy `Mapped[]` needs mutation; mark with `# noqa: MUTABLE_OK`.
- **Builders and accumulators.** The object is there to change (counter, buffer, state
  machine). Its docstring explains why.
- **Pydantic settings.** Tests override fields, so mutability is accepted.

Whenever `# noqa: MUTABLE_OK` appears, the class docstring states why mutation is needed.

### Default libraries

Use these unless `pyproject.toml` already chooses something else on purpose.

| Area | Library | Why |
|---|---|---|
| CLI | `typer` | builds the CLI from annotated function signatures |
| Terminal output | `rich` | tables, progress bars, tracebacks, markdown |
| HTTP client | [`httpx2`](https://github.com/pydantic/httpx2) | successor client under Pydantic stewardship, HTTP/2, brotli and zstd; always install `httpx2[http2,brotli,zstd]`; see `references/python/httpx2-optimization.md` |
| Validation | `pydantic` v2 | native validator with high speed, JSON Schema output |
| Web API | `fastapi` | async, built on Pydantic, emits OpenAPI |
| ORM | `sqlalchemy` 2.x (async) | typed `Mapped[]` columns, async sessions |
| Postgres driver | `asyncpg` through SQLAlchemy | fastest PG driver |
| AI agents | `pydantic-ai` | structured output, typed dependencies |
| TUI | `textual` | built on Rich, CSS layout, widgets |
| Logging | `rich.logging.RichHandler` | readable output; use `structlog` in production |

## pyproject.toml: one strict config

Create a new project with every strict default already in place:

```bash
node <skill>/scripts/new-project.mjs python shopcore
node <skill>/scripts/new-project.mjs python shopcore --path ./workspace
node <skill>/scripts/new-project.mjs python shopcore --lib   # library meant for publishing
```

The scaffold calls `uv init` and then adds basedpyright `typeCheckingMode = "all"`, ruff
`select = ["ALL"]` and strict pytest. It works on macOS, Linux and Windows.

To set up by hand: run `uv init --app shopcore`, then read `references/python/pyproject-strict.md`.

## PEP 723 inline metadata: required for every script

Each `.py` script, including throwaway ones, **must** carry PEP 723 inline metadata plus the
`# ─── How to run ───` comment block. There is no venv and no `requirements.txt`: the script
itself describes its environment. A script missing the usage block is not finished.

Scaffold one with `node <skill>/scripts/new-script.mjs <name> --deps "httpx2[http2,brotli,zstd]"`.
It writes into a temporary folder unless `--output` names a path.

Patterns, examples and anti-patterns are in `references/python/one-liners.md`.

## Load on demand

Read these with `read` only when the task needs them, not all up front.

| Topic | File |
|---|---|
| Complete pyproject.toml | `references/python/pyproject-strict.md` |
| Type patterns: NewType, Final, enums, narrowing | `references/python/type-patterns.md` |
| Data modeling: container choice, frozen, parse don't validate | `references/python/data-modeling.md` |
| Error handling: typed errors, union returns, exhaustive match | `references/python/error-handling.md` |
| Async with anyio | `references/python/async-anyio.md` |
| Data processing with polars and duckdb | `references/python/data-processing.md` |
| FastAPI with SQLAlchemy | `references/python/fastapi-stack.md` |
| Library decision tree | `references/python/libraries.md` |
| **httpx2 tuning** (required for all network code) | `references/python/httpx2-optimization.md` |
| **orjson** (JSON on the hot path; FastAPI and Pydantic v2 wiring) | `references/python/orjson-stack.md` |
| Single-file scripts with PEP 723 | `references/python/one-liners.md` |
| PydanticAI agents | `references/python/pydantic-ai.md` |
| Textual TUIs | `references/python/textual-tui.md` |

This file, `references/python/README.md`, is the index of the 14 Python references.

## httpx2 for every network call

All outgoing HTTP goes through [`httpx2`](https://github.com/pydantic/httpx2), installed as
`httpx2[http2,brotli,zstd]`. `requests`, `aiohttp` and the original `httpx` are all off limits.

**Every optimization is on from the start.** None of them is optional, staged or a nicety. A
bare `httpx2.AsyncClient()` counts as a bug, the same as a lint failure. Build clients with the
factory from `references/python/httpx2-optimization.md`, which sets: HTTP/2 on, a tuned pool
(200/40/30s), split timeouts (5/30/10/10), 3 transport retries, TCP_NODELAY, follow_redirects,
and event hooks for observability.

Whenever you write or review network code, **always read
`references/python/httpx2-optimization.md`** and copy the factory exactly. No exceptions.

## No-excuse checker

`scripts/check-python.py` finds the violations below. Run it after every editing session:
`python3 <skill>/scripts/check-python.py <paths>` (or through `uv run`).

| Rule ID | Flags | Escape hatch |
|---|---|---|
| `cast-any` | `cast(Any, ...)` | none, redesign the types |
| `type-ignore` | `# type: ignore` | none, fix the type |
| `pyright-ignore` | `# pyright: ignore` | none, fix the type |
| `bare-except` | `except:` without a class | none, name the exception |
| `silent-except` | `except X: pass` or `except X: ...` | none, handle or re-raise |
| `no-asyncio` | an `import asyncio` line | `# noqa: ANYIO_OK` |
| `no-pandas` | an `import pandas` line | `# noqa: PANDAS_OK` |
| `mutable-dataclass` | `@dataclass` lacking `frozen=True` | `# noqa: MUTABLE_OK` |
| `missing-slots` | `@dataclass` lacking `slots=True` | `# noqa: SLOTS_OK` |
| `raw-dict-return` | `-> dict` as a return type | `# noqa: DICT_OK` |
| `missing-assert-never` | `match` without an `assert_never` default arm | `# noqa: MATCH_OK` |
| `generic-exception` | `raise ValueError("...")` or `raise TypeError("...")` with only a string | `# noqa: GENERIC_ERR_OK` |
| `no-object` | `object` as an annotation (parameter, return, generic argument) | `# noqa: OBJECT_OK` |
| `if-elif-on-variant` | `if isinstance()` or `if x == Enum.V` chain that belongs in `match/case` | `# noqa: IF_VARIANT_OK` |
| `oversized-module` | more than 250 pure LOC (not blank, not comment) | `# noqa: SIZE_OK` |
| `broad-except` | `except Exception` or `except BaseException` | `# noqa: BROAD_EXCEPT_OK` |

Clear every finding before you call the work done. The strict basedpyright and ruff settings
catch everything else.

## Tests

Tests are held to the same bar. The few exceptions are already set in the `pyproject.toml`
per-file-ignores:

| Allowed in tests | Reason |
|---|---|
| `assert` | pytest is built on it (`S101` ignored) |
| Magic numbers | they are test data (`PLR2004` ignored) |
| Touching `_private` members | tests exercise internals (`SLF001` ignored) |
| No docstrings | the test name documents it (`D` ignored) |
| Unused function arguments | fixtures (`ARG` ignored) |

The iron list still applies: frozen dataclasses, typed errors, exhaustive match. A fixture class
that truly needs mutable state gets `# noqa: MUTABLE_OK`.

## Legacy code

When you touch a file that predates these rules, **write the new code strictly and leave the
old code alone in that change.** Mixing a feature with a style migration makes review harder
and bugs more likely. The size limit is the exception: before you add lines to a file that is
already over 250, move the unit you are touching into a file of its own.

## When this applies

These rules apply to every `.py` file you create or change. One-off scripts get the same
treatment; PEP 723 plus uv exists exactly to give throwaway code production hygiene.
