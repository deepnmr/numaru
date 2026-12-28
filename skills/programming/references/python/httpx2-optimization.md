# httpx2: the production baseline

Upstream: [pydantic/httpx2](https://github.com/pydantic/httpx2). It is the Python 3 HTTP client that continues HTTPX, now maintained by the Pydantic team.

Hard rule: all network traffic goes through `httpx2`, and every tuning knob below is switched on from the start. That means HTTP/2, brotli and zstd decoding, a larger connection pool, separate timeouts per phase, transport-level retries and TCP_NODELAY. Treat this as the floor. Constructing `httpx2.AsyncClient()` with no arguments is a defect.

## 1. Dependency line: all three extras

```toml
# pyproject.toml
dependencies = ["httpx2[http2,brotli,zstd]"]
```

| Extra | Pulls in | Reason it is required |
|---|---|---|
| `http2` | `h2`, for HTTP/2 multiplexing | Many concurrent requests share one TCP connection; no head-of-line blocking |
| `brotli` | `br` content decoding | Text and JSON bodies come out about 20% smaller than with gzip |
| `zstd` | Zstandard decoding | Ratio close to brotli, faster to decompress; part of the stdlib from Python 3.14 |
| `socks` | `socksio`, SOCKS5 proxies | Optional. Add it only when traffic goes through a SOCKS proxy |

`http2`, `brotli` and `zstd` are not up for debate. Leaving one out throws away speed.

## 2. Standard values

Do not treat these as ideas to weigh. They are the defaults every httpx2 client in the project uses, copied as they are.

```python
import socket

import httpx2

# Standard pool: wider and longer-lived than the library's.
POOL = httpx2.Limits(
    keepalive_expiry=30.0,         # library: 5 s, drops warm connections too soon
    max_connections=200,           # library: 100, too tight for fan-out
    max_keepalive_connections=40,  # library: 20, causes needless reconnects
)

# One budget per phase instead of one number for all.
BUDGET = httpx2.Timeout(
    connect=5.0,   # TCP plus TLS handshake
    pool=10.0,     # waiting for a free pooled connection
    read=30.0,     # waiting for the next response chunk
    write=10.0,    # pushing one request chunk out
)

# Turn off Nagle so small writes leave at once (no 40 ms hold).
TCP_OPTS: list[tuple[int, int, int]] = [(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)]
```

### Reasoning per setting

| Knob | httpx2 ships | We set | Why |
|---|---|---|---|
| `http2` | `False` | **`True`** | For any current API, multiplexing beats HTTP/1.1 outright |
| `max_connections` | 100 | 200 | Room for fan-out, so the pool does not run dry under load |
| `max_keepalive_connections` | 20 | 40 | More warm sockets kept, fewer TLS handshakes |
| `keepalive_expiry` | 5.0 s | 30.0 s | 5 s closes sockets in the gaps between bursts |
| timeout shape | `Timeout(5.0)` everywhere | split per phase | One 5 s value is too short for reads and too long for connects |
| `read` | 5.0 | 30.0 | Slow backends and streams need the margin |
| `pool` | 5.0 | 10.0 | Stated on purpose; if it fires, raise `max_connections` |
| `TCP_NODELAY` | off | **on** | Removes Nagle's 40 ms batching on small payloads |
| `retries` | 0 | 3 | Only retries `ConnectError` and `ConnectTimeout`, so it is safe |
| `follow_redirects` | `False` | **`True`** | APIs redirect often; failing on a 3xx is the wrong default |

## 3. Client factories: the only way to build a client

Put a module like this in the project and create every client through it.

```python
"""Single source of httpx2 clients: call create_async_client() or create_client()."""

from __future__ import annotations

import socket
import typing

import httpx2

Hook = typing.Callable[..., typing.Any]

_POOL = httpx2.Limits(keepalive_expiry=30.0, max_connections=200, max_keepalive_connections=40)
_BUDGET = httpx2.Timeout(connect=5.0, pool=10.0, read=30.0, write=10.0)
_TCP_OPTS: list[tuple[int, int, int]] = [(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)]


def create_client(
    *,
    base_url: str = "",
    headers: dict[str, str] | None = None,
    event_hooks: dict[str, list[Hook]] | None = None,
    http2: bool = True,
    limits: httpx2.Limits = _POOL,
    retries: int = 3,
    timeout: httpx2.Timeout = _BUDGET,
    **extra: typing.Any,
) -> httpx2.Client:
    pipe = httpx2.HTTPTransport(http2=http2, limits=limits, retries=retries, socket_options=_TCP_OPTS)
    return httpx2.Client(
        base_url=base_url,
        event_hooks=event_hooks or {},
        follow_redirects=True,
        headers=headers or {},
        timeout=timeout,
        transport=pipe,
        **extra,
    )


def create_async_client(
    *,
    base_url: str = "",
    headers: dict[str, str] | None = None,
    event_hooks: dict[str, list[Hook]] | None = None,
    http2: bool = True,
    limits: httpx2.Limits = _POOL,
    retries: int = 3,
    timeout: httpx2.Timeout = _BUDGET,
    **extra: typing.Any,
) -> httpx2.AsyncClient:
    pipe = httpx2.AsyncHTTPTransport(http2=http2, limits=limits, retries=retries, socket_options=_TCP_OPTS)
    return httpx2.AsyncClient(
        base_url=base_url,
        event_hooks=event_hooks or {},
        follow_redirects=True,
        headers=headers or {},
        timeout=timeout,
        transport=pipe,
        **extra,
    )
```

Calling it:

```python
# Async is the usual path.
async with create_async_client(base_url="https://billing.example.com") as billing:
    invoices = await billing.get("/invoices")

# Sync works the same way.
with create_client() as probe:
    status = probe.get("https://billing.example.com/ping")
```

Code that skips the factory is wrong. A plain `httpx2.AsyncClient()` runs without HTTP/2, without retries, without TCP_NODELAY, with a short keepalive and with one flat timeout.

## 4. When to override

About 95% of callers need nothing beyond the factory. Change a value only for a concrete reason:

| Situation | What to pass |
|---|---|
| Streaming LLM responses | `timeout=httpx2.Timeout(connect=10.0, read=None, write=10.0, pool=10.0)`: no read limit while streaming |
| One host, little concurrency | `limits=httpx2.Limits(max_connections=50, max_keepalive_connections=20, keepalive_expiry=60.0)` |
| Short one-off calls | `keepalive_expiry=5.0` so sockets are not kept around |
| Unix domain socket | `httpx2.AsyncHTTPTransport(uds="/path/to/socket", ...)` |
| mTLS with client certificate | build an `ssl` context, call `ctx.load_cert_chain(certfile=...)`, pass `verify=ssl_ctx` |
| SOCKS proxy | install `httpx2[socks]`, pass `proxy="socks5://..."` |

## 5. Event hooks: observability is mandatory

Every production client logs its requests. This is not optional.

```python
import logging
import time

log = logging.getLogger(__name__)

_LINE = "HTTP %s %s -> %d (%.3fs, %s)"


def _stamp(request: httpx2.Request) -> None:
    request.extensions["t0"] = time.perf_counter()


def _report(response: httpx2.Response) -> None:
    sent = response.request
    took = time.perf_counter() - sent.extensions.get("t0", 0)
    log.info(_LINE, sent.method, sent.url, response.status_code, took, response.http_version)


# AsyncClient wants coroutine hooks; wrap the same logic.
async def stamp_async(request: httpx2.Request) -> None:
    _stamp(request)


async def report_async(response: httpx2.Response) -> None:
    _report(response)


# Optional: turn every 4xx/5xx into an exception automatically.
async def fail_on_status(response: httpx2.Response) -> None:
    response.raise_for_status()
```

Pass them as `event_hooks={"request": [stamp_async], "response": [report_async, fail_on_status]}` for async clients, and `_stamp` / `_report` directly for sync clients.

## 6. Proving the setup

The script below measures a real endpoint. Use it to confirm the tuning is active, not to decide whether to apply it.

```python
"""Compare a bare httpx2 client with the tuned one against one URL."""

from __future__ import annotations

import socket
import time

import anyio
import httpx2

PROBE_URL = "https://billing.example.com/ping"
ROUNDS = 30


async def timed(tag: str, client: httpx2.AsyncClient) -> float:
    for _ in range(3):  # warm the pool first
        await client.get(PROBE_URL)
    t0 = time.perf_counter()
    for _ in range(ROUNDS):
        reply = await client.get(PROBE_URL)
        assert reply.status_code == 200
    total = time.perf_counter() - t0
    mean_ms = total / ROUNDS * 1000
    print(f"  {tag}: mean {mean_ms:.1f}ms over {ROUNDS} calls ({total:.2f}s)")
    return mean_ms


async def main() -> None:
    scores: dict[str, float] = {}

    async with httpx2.AsyncClient() as bare:  # the thing we expect to lose
        scores["bare"] = await timed("bare", bare)

    pipe = httpx2.AsyncHTTPTransport(
        http2=True,
        limits=httpx2.Limits(keepalive_expiry=30.0, max_connections=200, max_keepalive_connections=40),
        retries=3,
        socket_options=[(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)],
    )
    budget = httpx2.Timeout(connect=5.0, pool=10.0, read=30.0, write=10.0)
    async with httpx2.AsyncClient(follow_redirects=True, timeout=budget, transport=pipe) as tuned:
        scores["tuned"] = await timed("tuned", tuned)

    base = scores["bare"]
    print("\nresult")
    for tag, mean in scores.items():
        print(f"  {tag}: {mean:.1f}ms ({(mean - base) / base * 100:+.1f}% against bare)")


if __name__ == "__main__":
    anyio.run(main)
```

## 7. Every knob at a glance

### Client (`httpx2.AsyncClient`, `httpx2.Client`)

| Parameter (type) | Shipped | Ours |
|---|---|---|
| `base_url` (`str`) | `""` | set it for clients that talk to one API |
| `cert` (`CertTypes \| None`) | `None` | unchanged |
| `default_encoding` (`str \| Callable`) | `"utf-8"` | unchanged |
| `event_hooks` (`dict`) | `{}` | **logging hooks wired** |
| `follow_redirects` (`bool`) | `False` | **`True`** |
| `http1` (`bool`) | `True` | unchanged |
| `http2` (`bool`) | `False` | **`True`** |
| `limits` (`Limits`) | `Limits(100, 20, 5.0)` | **`Limits(200, 40, 30.0)`** |
| `max_redirects` (`int`) | 20 | unchanged |
| `mounts` (`dict[str, Transport]`) | `None` | unchanged |
| `proxy` (`str \| Proxy \| None`) | `None` | unchanged |
| `timeout` (`Timeout \| float \| None`) | `Timeout(5.0)` | **split 5 / 30 / 10 / 10 (connect / read / write / pool)** |
| `trust_env` (`bool`) | `True` | unchanged |
| `verify` (`ssl.SSLContext \| str \| bool`) | `True` | unchanged |

### Transport (`httpx2.AsyncHTTPTransport`, `httpx2.HTTPTransport`)

| Parameter (type) | Shipped | Ours |
|---|---|---|
| `http1` (`bool`) | `True` | unchanged |
| `http2` (`bool`) | `False` | **`True`** |
| `limits` (`Limits`) | `Limits(100, 20, 5.0)` | **`Limits(200, 40, 30.0)`** |
| `local_address` (`str \| None`) | `None` | unchanged |
| `proxy` (`str \| Proxy \| None`) | `None` | unchanged |
| `retries` (`int`) | 0 | **3** |
| `socket_options` (`Iterable[SOCKET_OPTION]`) | `None` | **`[TCP_NODELAY]`** |
| `uds` (`str \| None`) | `None` | unchanged |

### `httpx2.Timeout` and `httpx2.Limits`

| Field | Shipped | Ours |
|---|---|---|
| `Timeout.connect` | 5.0 | 5.0 |
| `Timeout.read` | 5.0 | **30.0** |
| `Timeout.write` | 5.0 | **10.0** |
| `Timeout.pool` | 5.0 | **10.0** |
| `Limits.max_connections` | 100 | **200** |
| `Limits.max_keepalive_connections` | 20 | **40** |
| `Limits.keepalive_expiry` | 5.0 | **30.0** |

### Async backend

The underlying `httpcore2` runs on `anyio` out of the box, so it serves asyncio and trio alike. On an anyio stack nothing extra is needed. Trio users add `httpcore2[trio]`.
