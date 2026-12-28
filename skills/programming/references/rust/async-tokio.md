# Tokio: async defaults

Default moves for async Rust: structured task trees, explicit cancellation, blocking work kept off the
runtime, the right channel per job.

## Runtime

```rust
#[tokio::main] // services and real-work CLIs: multi-thread, one worker per core
async fn main() -> anyhow::Result<()> { /* ... */ }

#[tokio::main(flavor = "current_thread")] // tiny CLIs or wasm, after measuring
async fn main() -> anyhow::Result<()> { /* ... */ }
```

Keep the default worker count. Set `worker_threads` only for a measured reason or a deployment
constraint (a container CPU quota the runtime cannot see, a desktop tool sharing the machine). CPU-heavy
work never gets extra workers; it leaves the runtime (see Blocking work).

## Spawning

Dropping the `JoinHandle<T>` of `tokio::spawn` detaches the task; it still runs to completion. For
structured concurrency, own tasks in a `JoinSet`:

```rust
let mut pending = tokio::task::JoinSet::new();
for id in invoice_ids {
    let api = api.clone();
    pending.spawn(async move { load_invoice(&api, id).await });
}
let mut invoices = Vec::new();
while let Some(outcome) = pending.join_next().await {
    match outcome {
        Ok(Ok(inv)) => invoices.push(inv),
        Ok(Err(error)) => tracing::warn!(%error, "invoice load failed"),
        // Panic: propagate, or accept a degraded result set.
        Err(e) if e.is_panic() => tracing::error!(?e, "loader panicked"),
        Err(e) => tracing::error!(?e, "loader join error"),
    }
}
```

A `JoinSet` tells you when all its tasks are done, aborts every running task when dropped, and lets
you handle failures one at a time instead of all-or-nothing.

Fixed groups: `join!` waits for all; `try_join!` returns at the first `Err`:

```rust
let (orders, stock, prices) = tokio::try_join!(fetch_orders(), fetch_stock(), fetch_prices())?;
```

On that error the other futures are dropped mid-flight. Dropping cancels; it does not roll back.
Side effects already started stay started.

First-of-many is `select!`:

```rust
tokio::select! {
    biased; // poll arms top to bottom
    _ = stop_rx.recv() => { tracing::info!("stop requested"); return Ok(()); }
    conn = listener.accept() => serve_connection(conn?).await?,
}
```

Without `biased` the arms are polled in random order each pass (fair). Use `biased` only for a
deliberate priority, such as shutdown first.

## Cancellation

A dropped future is cancelled, e.g. each losing `select!` arm. **Always ask: if this future is dropped
mid-await, what state is left?**

| Cancel-safe | Cancel-unsafe |
|---|---|
| channel `recv()`, listener `accept()` | `read_exact`, `read_to_end`, `read_to_string`: bytes read so far are lost |
| `watch::Receiver::changed()` / `wait_for` | `write_all` / `write_all_buf`: an unknown prefix is already written |
| `AsyncReadExt::read` / `read_buf`: data lands in your buffer only on completion | custom futures with side effects before they suspend |

Tokio documents cancel safety per method; check it for every future used as a `select!` arm in a loop.
For a cancel-unsafe operation, keep progress outside the future (a buffer living across iterations) or
give it its own task. Mark your own cancel-unsafe functions in a rustdoc `# Cancel Safety` section.

Cancel a task tree cooperatively with `tokio_util::sync::CancellationToken`; tasks exit where they
choose, so cleanup runs. Pass child tokens down so the whole tree stops together.

```rust
let root = tokio_util::sync::CancellationToken::new();
let token = root.child_token();
tokio::spawn(async move {
    tokio::select! {
        _ = reconcile_ledger() => { /* done */ }
        _ = token.cancelled() => { /* flush, release */ }
    }
});
root.cancel(); // later
```

## Timeouts

```rust
match tokio::time::timeout(Duration::from_secs(5), fetch_quote(sym)).await {
    Err(_elapsed) => Err(anyhow::anyhow!("quote for {sym} timed out")),
    Ok(res) => res.map_err(Into::into),
}
```

Every external I/O boundary gets a timeout. "Wait forever" as a default is a bug.

## Blocking work

NEVER block inside an async task. Symptoms: deadlock, all futures stalled, latency cliffs.

CPU-heavy work (parsing, hashing, images) or sync I/O (rusqlite, OS calls without async wrappers) goes
to `spawn_blocking`:

```rust
let digest = tokio::task::spawn_blocking(move || hash_archive(&bytes)).await?;
```

Sustained CPU parallelism goes to a dedicated pool (`rayon`); tokio's blocking pool is sized for many
short blocking calls. The ban also covers innocent-looking std calls in an `async fn`:
`std::thread::sleep` (use `tokio::time::sleep`), `std::fs::*` (use `tokio::fs` or batch into one
`spawn_blocking`), and `blocking_recv` / `blocking_lock` (they panic inside a runtime).

## Channels

| Need | Use |
|---|---|
| many async producers, one consumer | `tokio::sync::mpsc::channel(cap)` |
| same, sync and async sides mixed | `flume::bounded(cap)` |
| fan-out, latest value only | `tokio::sync::watch::channel(initial)` |
| fan-out, every value queued | `tokio::sync::broadcast::channel(cap)` |
| one reply | `tokio::sync::oneshot::channel()` |
| backpressured item stream | `tokio::sync::mpsc::Receiver` + `ReceiverStream` |

```rust
let (job_tx, mut job_rx) = tokio::sync::mpsc::channel::<ShipmentJob>(256);
tokio::spawn(async move {
    while let Some(job) = job_rx.recv().await {
        if let Err(error) = dispatch(job).await { tracing::warn!(%error, "job failed"); }
    }
    tracing::info!("queue closed; worker exits");
});
job_tx.send(ShipmentJob::new(order_id)).await?; // waits when full = backpressure
```

Bound every channel. An unbounded channel is a memory leak that has not happened yet.

## Streams

`futures::Stream` is the async `Iterator`: paginated fetches, long-poll responses, file lines.

```rust
use futures::stream::{StreamExt, TryStreamExt};
let pages: Vec<Page> = futures::stream::iter(urls)
    .map(|u| async move { download_page(&u).await })
    .buffer_unordered(8) // at most 8 in flight
    .try_collect()
    .await?;
```

`buffer_unordered(n)` is the throttle; use it instead of spawning N tasks by hand. A channel becomes a
stream with `tokio_stream::wrappers::ReceiverStream::new(rx)` (e.g. to feed an SSE response).

## Graceful shutdown

```rust
/// Ctrl-C or SIGTERM. A source that cannot be installed is logged and
/// then pends forever, so the other one still works.
async fn shutdown_signal() {
    use tokio::signal;
    let interrupt = async {
        if let Err(error) = signal::ctrl_c().await {
            tracing::error!(%error, "no ctrl-c handler");
            std::future::pending::<()>().await;
        }
    };
    #[cfg(not(unix))]
    let sigterm = std::future::pending::<()>();
    #[cfg(unix)]
    let sigterm = async {
        match signal::unix::signal(signal::unix::SignalKind::terminate()) {
            Err(error) => {
                tracing::error!(%error, "no SIGTERM handler");
                std::future::pending::<()>().await;
            }
            Ok(mut s) => { s.recv().await; }
        }
    };
    tokio::select! { () = sigterm => {}, () = interrupt => {} }
    tracing::info!("shutdown signal");
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let stop = CancellationToken::new();
    let server = tokio::spawn(run_server(stop.child_token()));
    shutdown_signal().await;
    stop.cancel();
    match tokio::time::timeout(Duration::from_secs(10), server).await {
        Ok(joined) => joined??, // JoinError (panic) and the server's error both surface
        Err(_) => tracing::warn!("server not stopped after 10s"),
    }
    Ok(())
}
```

Signal arrives, cancel the token shared with the server, its `select!` arms see it and exit cleanly,
and the wait has a timeout so a stuck worker cannot hang shutdown.

## Locks, guards, semaphores

- `tokio::sync::Mutex` / `RwLock`: async locks for state shared by tasks. **Never hold one across
  `.await` without thinking it through**; you serialize the system.
- `std::sync::Mutex` / `parking_lot::Mutex`: for critical sections that never span an `.await`; choose
  per `references/rust/concurrency.md`.
- Nothing guard-like may live across `.await`: no sync lock guard, no `watch` borrow, no `span.enter()`
  guard. Instrument the future instead: `fut.instrument(span).await`.
- `tokio::sync::Semaphore` caps concurrent operations ("max 10 HTTP requests in flight", "max 3 DB
  writers"):

```rust
let slots = Arc::new(tokio::sync::Semaphore::new(10));
let mut uploads = JoinSet::new();
for receipt in receipts {
    let permit = Arc::clone(&slots).acquire_owned().await?;
    uploads.spawn(async move { let _p = permit; upload(&receipt).await }); // freed at task end
}
```

## Common mistakes

1. **Sync mutex held across `.await`**: runs, then deadlocks at scale. Release first or use
   `tokio::sync::Mutex`.
2. **Ignoring a `JoinHandle` result**: a panicked task returns `Err(JoinError)`; skip the `?` and the
   panic is swallowed.
3. **`tokio::spawn` instead of `JoinSet`**: detached tasks outlive the parent and leak.
4. **Unbounded channels**: always a capacity.
5. **`block_on` in async context**: deadlock on `current_thread`, performance cliff on `multi_thread`.
6. **CPU-heavy work in an `async fn`**: use `spawn_blocking` or `rayon`.
7. **External I/O without timeout**: wrap every network or filesystem `await` in `tokio::time::timeout`.

## Testing

```rust
#[tokio::test]
async fn reads_invoice_number() {
    let mock = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string(r#"{"number":42}"#))
        .mount(&mock)
        .await;
    assert_eq!(billing::get_invoice(&mock.uri()).await.unwrap().number, 42);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn settles_in_parallel() { /* ... */ }

#[tokio::test(start_paused = true)] // virtual time
async fn an_hour_in_no_time() {
    let t0 = tokio::time::Instant::now();
    tokio::time::sleep(Duration::from_secs(3600)).await;
    assert!(t0.elapsed() >= Duration::from_secs(3600)); // wall clock: ~0 ms
}
```

The default test runtime is `current_thread`. That selects a scheduler; it does not make tests
deterministic. Wait for the exact event (channel message, `Notify`, `watch` change) or use paused time,
never a real `sleep`.

## Async traits and closures

`async fn` in traits is stable since 1.75, with static dispatch:

```rust
trait BlobStore {
    async fn fetch(&self, name: &str) -> Result<Option<Vec<u8>>, BlobError>;
}
```

Limits: callers cannot require the future to be `Send` (spawning a call on a generic `S: BlobStore`
fails), and the trait is not `dyn`-compatible. For `Send`, declare
`fn fetch(&self, name: &str) -> impl Future<Output = ...> + Send;`. For `dyn BlobStore`, box the future
(`Pin<Box<dyn Future<Output = T> + Send + '_>>`) or use `async-trait`; pick `dyn` only for runtime
heterogeneity.

An async callback that borrows from its caller is `F: AsyncFn(&Request) -> Response`
(`std::ops::AsyncFn`, 1.85), not `F: Fn(&Request) -> Fut`, which cannot name a future borrowing its
argument.

## When not to use async

- CPU-heavy single-threaded code without I/O: plain `fn` + `rayon`, simpler and often faster.
- A script doing one HTTP call: sync `ureq`.
- FFI-heavy code with a sync foreign side.

Async pays off with many concurrent I/O operations, or when cancellation must be first-class.
