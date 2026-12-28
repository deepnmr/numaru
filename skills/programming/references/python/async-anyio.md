# AnyIO in Place of asyncio

> **Rule of this skill:** `import asyncio` is banned. Only `import anyio` is used.
> Written against AnyIO 4.x for Python projects in 2026.

## 1. Task groups, the central primitive

AnyIO gives you **structured concurrency** through task groups. A task group is an async
context manager; the block does not exit until every child task has finished.

### `start_soon`: launch without waiting

```python
import anyio

async def reconcile(batch: int) -> None:
    await anyio.sleep(1)
    print(f"batch {batch} reconciled")

async def main() -> None:
    async with anyio.create_task_group() as tg:
        for batch in range(3):
            tg.start_soon(reconcile, batch)
    print("every batch is done")

anyio.run(main)
```

`tg.start_soon(func, *args, name=None)`:
- `func` is a **coroutine function**, not a coroutine object.
- `name` is optional and only helps introspection and debugging.
- Nothing is returned. Exceptions surface as an `ExceptionGroup` when the group exits.

### `start`: wait until the task says it is ready

Use it when the child has to finish setting up before the parent goes on, for example a server
that must listen before anyone connects.

```python
import anyio
from anyio import create_task_group, run, TASK_STATUS_IGNORED
from anyio.abc import TaskStatus

async def serve_ledger(port: int, *, task_status: TaskStatus[None] = TASK_STATUS_IGNORED) -> None:
    listener = await anyio.create_tcp_listener(local_host="127.0.0.1", local_port=port)
    task_status.started()  # releases the waiting tg.start()
    await listener.serve(on_connection)

async def main() -> None:
    async with create_task_group() as tg:
        await tg.start(serve_ledger, 9000)  # returns once started() was called
        # the listener exists now
        async with await anyio.connect_tcp("127.0.0.1", 9000) as conn:
            ...

run(main)
```

Choose `start_soon` when readiness does not matter to you. Choose `start` when the task has to
report readiness before you continue.

### `create_task`: getting a return value (AnyIO 4.14 and later)

```python
async def net_total(gross: int, tax: int) -> int:
    return gross - tax

async def main() -> None:
    async with anyio.create_task_group() as tg:
        handle = tg.create_task(net_total(120, 20))
        value = await handle          # 100
        print(handle.return_value)    # 100 as well

anyio.run(main)
```

`tg.create_task(coro, *, name=None, context=None) -> TaskHandle[T]`:
- Gives back a `TaskHandle` that you `await` to get the result.
- When the task raises, awaiting the handle raises `TaskFailed` (or `TaskCancelled`).
- This is the standard substitute for `asyncio.gather` when results are needed.

## 2. asyncio to anyio translation

| asyncio | anyio | Remarks |
|---|---|---|
| `asyncio.gather(a, b, c)` | `tg.create_task(a)`, `tg.create_task(b)`, `tg.create_task(c)`, then `results = [await h for h in handles]` | there is no gather; structured concurrency needs an explicit task group; for work without results use `tg.start_soon` |
| `asyncio.create_task(coro)` | `tg.start_soon(func, *args)` or `tg.create_task(coro)` | `start_soon` wants a coroutine **function** plus arguments; `create_task` wants a coroutine **object** and returns a handle |
| `asyncio.sleep(n)` | `anyio.sleep(n)` | same behaviour |
| `asyncio.wait_for(coro, timeout)` | `with anyio.fail_after(timeout): await coro` | raises `TimeoutError`; `move_on_after` times out quietly |
| `asyncio.Event()` | `anyio.Event()` | AnyIO events **cannot be reused**; make a new one instead of calling `.clear()` |
| `asyncio.Lock()` | `anyio.Lock()` | use `async with lock:`; add `fast_acquire=True` on hot paths |
| `asyncio.Semaphore(n)` | `anyio.Semaphore(n)` | the same; add `fast_acquire=True` on hot paths |
| `asyncio.Condition()` | `anyio.Condition()` | same behaviour |
| `asyncio.run(main())` | `anyio.run(main)` | entry point that works on any backend |
| `asyncio.Queue(maxsize=N)` | `anyio.create_memory_object_stream[T](max_buffer_size=N)` | yields `(send_stream, receive_stream)`; the receiving end supports `async for` |
| `asyncio.to_thread(fn, *args)` | `anyio.to_thread.run_sync(fn, *args)` | accepts `abandon_on_cancel=True` and a custom `limiter` |
| `asyncio.run_coroutine_threadsafe(coro, loop)` | `anyio.from_thread.run(func, *args)` | run async code from a worker thread |
| `loop.call_soon_threadsafe(callback)` | `anyio.from_thread.run_sync(func, *args)` | run sync code on the event loop thread from a worker thread, **and get its return value** |
| `asyncio.shield(coro)` | `with anyio.CancelScope(shield=True): ...` | AnyIO shielding leaves no orphaned tasks |
| `asyncio.timeout(delay)` | `with anyio.fail_after(delay): ...` | AnyIO cancels by level, not by edge |
| `asyncio.CancelledError` | `anyio.get_cancelled_exc_class()` | the portable way to catch cancellation on any backend |

## 3. Cancellation and CancelScope

AnyIO follows Trio and cancels by **level**; asyncio cancels by **edge**.

- **Edge** (asyncio): one `CancelledError` is thrown into the task. If the task catches it and
  does not re-raise, it simply keeps going.
- **Level** (anyio): while a task sits inside a scope that is effectively cancelled, each yield
  point raises a fresh cancellation exception.

### A plain CancelScope

```python
from anyio import create_task_group, get_cancelled_exc_class, run, sleep

async def poller() -> None:
    try:
        await sleep(10)
    except get_cancelled_exc_class():
        print("poller stopped")
        raise  # cancellation must ALWAYS be re-raised

async def main() -> None:
    async with create_task_group() as tg:
        tg.start_soon(poller)
        await sleep(0.1)
        tg.cancel_scope.cancel()  # stops every child

run(main)
```

### Shielding

A shielded block is protected from cancellation coming from outside. Cleanup depends on it.

```python
from anyio import CancelScope, create_task_group, run, sleep

async def main() -> None:
    async with create_task_group() as tg:
        with CancelScope(shield=True):
            tg.start_soon(flush_journal)
            tg.cancel_scope.cancel()  # the shielded block is not affected
            await sleep(1)            # still runs to the end

run(main)
```

**Shield plus timeout for an orderly shutdown:**

```python
from anyio import move_on_after

async def settle(conn) -> None:
    try:
        await post_entries()
    except BaseException:
        # give cleanup up to 10 s, then give up on it
        with move_on_after(10, shield=True):
            await conn.aclose()
        raise
```

### What structured concurrency guarantees

Every task group owns a `CancelScope`. When a child raises:
1. the group's cancel scope is cancelled;
2. every other child is cancelled;
3. the group waits until all children have ended;
4. the original exception is raised again, inside an `ExceptionGroup` if there are several.

## 4. Timeouts

There are two context managers, and each builds a `CancelScope` under the hood.

### `fail_after`: raise when time runs out

```python
from anyio import fail_after, run, sleep

async def main() -> None:
    try:
        with fail_after(5) as scope:
            await sleep(10)
    except TimeoutError:
        print("too slow")
        print(scope.cancelled_caught)  # True

run(main)
```

### `move_on_after`: give up quietly

```python
from anyio import move_on_after, run, sleep

async def main() -> None:
    with move_on_after(5) as scope:
        await sleep(10)
        print("never reached")

    print("left the block; cancelled =", scope.cancelled_caught)

run(main)
```

### With a shield

```python
from anyio import move_on_after

# Up to 10 s for cleanup, and outer cancellation cannot cut it short
with move_on_after(10, shield=True):
    await conn.aclose()
```

## 5. Memory object streams instead of queues

They replace `asyncio.Queue` with something safer, typed and suited to structured concurrency.

```python
from anyio import create_memory_object_stream, create_task_group, run
from anyio.streams.memory import MemoryObjectReceiveStream

async def bookkeeper(inbox: MemoryObjectReceiveStream[str]) -> None:
    async with inbox:  # closes the receiving end on exit
        async for entry in inbox:
            print("booked", entry)

async def main() -> None:
    # Typed creation, AnyIO 4 syntax
    outbox, inbox = create_memory_object_stream[str](max_buffer_size=10)

    async with create_task_group() as tg:
        tg.start_soon(bookkeeper, inbox)
        async with outbox:
            for n in range(5):
                await outbox.send(f"entry {n}")
        # outbox is closed, so the async for in bookkeeper ends by itself

run(main)
```

How they differ from `asyncio.Queue`:
- **Bounded by default.** With `max_buffer_size=0`, `send` blocks until a receiver takes the
  item.
- **Clonable.** Each producer or consumer closes its own clone; the stream ends only once
  **every** clone of one side is closed.
- **Async iterable.** `async for item in receive_stream:` works without extra code.
- **Typed.** `create_memory_object_stream[T]()` is generic.
- **Sync close.** Both `close()` and `async with` are available.

## 6. Choosing a backend

AnyIO code is not tied to a backend; the same code runs on asyncio and on Trio.

```python
import anyio

async def main() -> None:
    print("backend:", anyio.current_async_library())
    await anyio.sleep(1)

anyio.run(main)                                                    # default: asyncio
anyio.run(main, backend="trio")                                    # pick one explicitly
anyio.run(main, backend="asyncio", backend_options={"debug": True})
```

**Rule for libraries:** never fix the backend. The application decides through `anyio.run()`.
A library imports only `anyio` and stays away from backend-specific APIs.

## 7. Living with asyncio-only libraries

### On the asyncio backend

A third-party library that only speaks asyncio (it hands back asyncio coroutine objects) works
as is on the asyncio backend, because AnyIO sits on top of asyncio's event loop there:

```python
import anyio
import legacy_asyncio_client  # gives back asyncio futures and coroutines

async def main() -> None:
    # works: on the asyncio backend the await goes straight through
    rates = await legacy_asyncio_client.fetch_rates()

anyio.run(main, backend="asyncio")
```

**Important:** this holds **only** on the `asyncio` backend. Under `trio`, native asyncio
objects fail.

### When asyncio APIs cannot be avoided

A few needs have no AnyIO counterpart and want the event loop directly:

| Need | asyncio API | AnyIO way |
|---|---|---|
| Signal handlers | `loop.add_signal_handler()` | `anyio.open_signal_receiver()` |
| Custom protocols | `asyncio.Protocol` | AnyIO streams and sockets |
| Manipulating futures directly | `asyncio.Future` | avoid; use AnyIO primitives |
| Eager task factories | `asyncio.eager_task_factory` | experimental in AnyIO; avoid |

If the running loop is truly needed:

```python
import asyncio  # noqa: ANYIO_OK

async def main() -> None:
    loop = asyncio.get_running_loop()
    # ... loop-specific work ...
    # WARNING: from here on the code only runs on the asyncio backend

anyio.run(main, backend="asyncio")
```

**Best practice:** hide asyncio-only code behind a backend-neutral facade and document that the
feature needs the asyncio backend.

## 8. Patterns to copy

### Parallel HTTP calls with a timeout and cleanup

```python
import anyio

async def download(path: str) -> bytes:
    await anyio.sleep(0.5)  # stands in for real I/O
    return b"payload"

async def main() -> None:
    paths = ["/a", "/b", "/c"]
    async with anyio.create_task_group() as tg:
        with anyio.move_on_after(5):
            for path in paths:
                tg.start_soon(download, path)
        # on timeout every task is cancelled and the group waits for their cleanup

anyio.run(main)
```

### Producer and consumer over a memory object stream

```python
import anyio
from anyio.streams.memory import MemoryObjectReceiveStream, MemoryObjectSendStream

async def emit(out: MemoryObjectSendStream[int]) -> None:
    async with out:
        for seq in range(100):
            await out.send(seq)

async def drain(inp: MemoryObjectReceiveStream[int]) -> None:
    async with inp:
        async for seq in inp:
            print(f"handled {seq}")

async def main() -> None:
    out, inp = anyio.create_memory_object_stream[int](max_buffer_size=5)
    async with anyio.create_task_group() as tg:
        tg.start_soon(drain, inp)
        tg.start_soon(emit, out)

anyio.run(main)
```

### Blocking code from async code

```python
import time

import anyio

async def main() -> None:
    # the blocking call runs on a worker thread
    await anyio.to_thread.run_sync(time.sleep, 2)
    print("finished")

anyio.run(main)
```

### Async code from a worker thread

```python
import anyio

def on_worker_thread() -> None:
    # from inside the worker, hop back onto the event loop
    anyio.from_thread.run_sync(print, "greeting from the thread")
    anyio.from_thread.run(anyio.sleep, 1)

async def main() -> None:
    await anyio.to_thread.run_sync(on_worker_thread)

anyio.run(main)
```

### Orderly shutdown with shielded cleanup

```python
import anyio

async def listener() -> None:
    try:
        await anyio.sleep_forever()
    except anyio.get_cancelled_exc_class():
        with anyio.CancelScope(shield=True):
            await anyio.sleep(0.5)  # pretend cleanup
            print("listener closed")
        raise

async def main() -> None:
    async with anyio.create_task_group() as tg:
        tg.start_soon(listener)
        await anyio.sleep(1)
        tg.cancel_scope.cancel()

anyio.run(main)
```

## References

- AnyIO docs (stable): https://anyio.readthedocs.io/en/stable/
- AnyIO source (HEAD `cb245dba`): https://github.com/agronholm/anyio
- Tasks: https://anyio.readthedocs.io/en/stable/tasks.html
- Cancellation and timeouts: https://anyio.readthedocs.io/en/stable/cancellation.html
- Streams: https://anyio.readthedocs.io/en/stable/streams.html
- Synchronization: https://anyio.readthedocs.io/en/stable/synchronization.html
- Threads: https://anyio.readthedocs.io/en/stable/threads.html
- Basics and backends: https://anyio.readthedocs.io/en/stable/basics.html
- Why asyncio falls short: https://anyio.readthedocs.io/en/stable/why.html
