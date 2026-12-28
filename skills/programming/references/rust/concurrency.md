# Concurrency: locks, atomics, channels, loom

How to pick a synchronization tool without walking into soundness bugs.

## Levels

| Level | Tools | Role |
|---|---|---|
| 1, top | `tokio::sync::mpsc` / `broadcast` / `watch` | message passing; default for new code |
| 2 | `Arc<Mutex<T>>` / `Arc<RwLock<T>>` | shared mutable state; common, easy to get right |
| 3 | `std::sync` / `parking_lot::{Mutex, RwLock, Condvar}` | sync locks, critical section has no `.await` |
| 4 | `AtomicUsize`, `AtomicBool`, `AtomicPtr` | single-word lock-free state |
| 5, bottom | `UnsafeCell` + `unsafe` + loom + miri | custom lock-free / wait-free primitives |

**Start at level 1.** Go lower only after measuring a real bottleneck.

## Picking by kind of state

| State | Use |
|---|---|
| config, read-only after start | `Arc<Config>`, no lock |
| work queue | `tokio::sync::mpsc::channel(cap)` |
| latest value for many readers | `tokio::sync::watch::channel(initial)` |
| broadcast, each consumer sees every value | `tokio::sync::broadcast::channel(cap)` |
| request/response within one task tree | `tokio::sync::oneshot::channel()` |
| counter | `AtomicU64` (or `AtomicUsize`) |
| flag / set-once | `AtomicBool` / `OnceLock<T>` / `OnceCell<T>` |
| mutated by many, cheap critical sections | async: `tokio::sync::Mutex<T>`; sync, no `.await` held: `std::sync::Mutex<T>` / `parking_lot::Mutex<T>` |
| many readers, few writers | async: `tokio::sync::RwLock<T>`; sync: `std::sync::RwLock<T>` / `parking_lot::RwLock<T>` |
| custom lock-free primitive (channels, hazard pointers) | `UnsafeCell` + atomics, loom- and miri-tested, plus a co-author |

## Atomics

For counters bumped from many threads (`AtomicU64`), one-shot flags (`AtomicBool`) and pointer
publication (`AtomicPtr<T>`).

```rust
use std::sync::atomic::{AtomicUsize, Ordering};
let shipped = AtomicUsize::new(0);
shipped.fetch_add(1, Ordering::Relaxed);       // plain tally, nothing else synchronized
let so_far = shipped.load(Ordering::Relaxed);  // read it from elsewhere
```

| Ordering | When |
|---|---|
| `Relaxed` | standalone counter; no other memory depends on it |
| `Acquire` (loads) / `Release` (stores) | publish/consume: write data, release a flag; readers acquire the flag, then read |
| `AcqRel` | read-modify-write that observes and publishes, e.g. `fetch_add` on a sequence number |
| `SeqCst` | one total order over all `SeqCst` ops; strongest, slowest. Use when unsure; weaken only after loom testing |

**Unsure? `SeqCst`.** The cost is usually negligible; anything weaker needs loom.

Publication: write data, then `store(true, Release)`; a reader whose `load(Acquire)` sees `true` also
sees everything written before the store. Never hand-roll this around a `static mut` (the 2024 edition
denies references to it; every access is `unsafe`). `OnceLock<T>` is this pattern with a safe API:

```rust
static RATES: std::sync::OnceLock<RateTable> = std::sync::OnceLock::new();
// writer, once: RATES.set(t) -> Err(t) when already set
// reader:       RATES.get() is Some only after that set completed
```

## std vs parking_lot vs tokio mutex

| | `std::sync::Mutex` | `parking_lot::Mutex` | `tokio::sync::Mutex` |
|---|---|---|---|
| Speed | fast (futex since 1.62) | fast (adaptive spin, smaller) | slower (await-aware) |
| Poisoning | yes (`PoisonError`) | no | no |
| Across `.await` | dangerous (deadlock on current-thread runtime) | dangerous | safe |
| Drop of guard releases; RAII guard | yes (`MutexGuard`) | yes | yes |
| `const` constructor | yes (since 1.63) | yes | no |
| Async | no | no | yes |

- Short critical section, no await: `std::sync::Mutex`; `parking_lot::Mutex` if the crate already uses
  it or you want no poisoning. Neither is always faster; measure before switching for speed.
- Held across `.await`: `tokio::sync::Mutex`.
- Static init, app config: `OnceLock` / `LazyLock`.
- A std `PoisonError` means another thread panicked mid-update. Propagate it, or recover deliberately
  with `into_inner()`; never `unwrap()` it away.

### Deadlock: sync guard over an await

```rust
let mut held = tally.lock();      // parking_lot::Mutex<u64>
refresh_cache().await;            // WRONG: guard alive across the await
*held += 1;
```

On `current_thread` this deadlocks: the future parks holding the lock, a sibling future on the same
thread blocks on it, and with it the executor. On `multi_thread` it works but serializes everything.
Fix: scope the guard (`{ *tally.lock() += 1; }` then `refresh_cache().await`), or use
`tokio::sync::Mutex`, whose guard is `Send` across awaits.

## Channels

**mpsc** is the workhorse. Capacity is the backpressure budget; `send().await` waits when full.
**Never `unbounded_channel()`** unless a hard bound exists elsewhere; otherwise it leaks slowly.

```rust
let (work_tx, mut work_rx) = tokio::sync::mpsc::channel::<RefundJob>(256);
tokio::spawn(async move {
    while let Some(r) = work_rx.recv().await { execute_refund(r).await; }
});
work_tx.send(RefundJob::new(order_id)).await?;
```

**watch** gives readers only the newest value; older updates are dropped. Ideal for config reload,
leadership changes, "current time". A `borrow()` guard blocks the sender, so never hold it across
`.await`:

```rust
let (rules_tx, mut rules_rx) = tokio::sync::watch::channel(TaxRules::default());
rules_tx.send(updated)?; // publisher
loop {                   // subscriber
    rules_rx.changed().await?;
    let rules = rules_rx.borrow_and_update().clone(); // lock dropped before the await below
    reprice_with(&rules).await;
}
```

**broadcast**: each subscriber (`tx.subscribe()`) has its own buffer, e.g.
`broadcast::channel::<LedgerEvent>(1024)`. One that falls behind by more than the buffer gets
`RecvError::Lagged(n)` and skips those messages. Decide explicitly: log and continue, or drop the
subscriber and reconnect.

**oneshot** is the standard request/response with an actor:

```rust
let (reply_tx, reply_rx) = tokio::sync::oneshot::channel::<Quote>();
pricing_actor.send(QuoteRequest { reply: reply_tx }).await?;
let quote = reply_rx.await?;
```

## Semaphores

Cap concurrent operations: max 10 outbound HTTP requests, max 3 DB connections writing, max N tokio
tasks on heavy CPU.

```rust
let gate = Arc::new(tokio::sync::Semaphore::new(10));
for export in exports {
    let permit = Arc::clone(&gate).acquire_owned().await?;
    running.spawn(async move { let _slot = permit; run_export(export).await }); // JoinSet
}
```

A one-permit semaphore is a mutex; use a real `Mutex` then, the intent is clearer.

## Arc, Rc, Weak

`Arc<T>` shares ownership across threads; `Rc<T>` is single-thread and never crosses one.

```rust
let catalog = Arc::new(ProductCatalog::load());
for _ in 0..workers {
    let view = Arc::clone(&catalog);
    readers.spawn(async move { serve_lookups(&view).await });
}
```

`Arc::clone(&x)` bumps a refcount; no data is copied. Always write `Arc::clone(&x)`, never `x.clone()`
(`clone_on_ref_ptr`), so a deep clone cannot hide behind the same spelling. **No cloning in hot loops**
when a reference works: pass `&Arc<T>`, and clone only to move ownership across a thread/task boundary.
`Weak<T>` serves back-references in graphs and parent pointers, avoiding cycles.

## Once-init

```rust
use std::sync::LazyLock;
static SKU_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    #[expect(clippy::expect_used, reason = "fixed literal; a unit test compiles it")]
    regex::Regex::new(r"[A-Z]{3}-\d{4}").expect("SKU regex literal is valid")
});

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Fallible setup stays in main where `?` reports it; pass results down, no globals.
    let settings = Settings::from_env()?;
    let db = sqlx::PgPool::connect(&settings.database_url).await?;
    serve(&settings, &db).await
}
```

A `LazyLock` closure runs on first access, where no caller can handle an error, so it holds only
values that cannot fail at runtime. `OnceLock` (1.70) and `LazyLock` (1.80) are in `std::sync`; do not
use `once_cell` or `lazy_static!` in new code.

## Loom

When `unsafe` takes part in a concurrent algorithm, miri's single-thread model is not enough; loom
explores thread interleavings exhaustively.

```toml
[target.'cfg(loom)'.dev-dependencies]
loom = "0.7" # built only with --cfg loom
```

```rust
#[cfg(not(loom))]
use std::sync::{atomic::{AtomicUsize, Ordering}, Arc};
#[cfg(loom)]
use loom::sync::{atomic::{AtomicUsize, Ordering}, Arc};

#[cfg(loom)]
#[test]
fn push_pop_race_keeps_ring_coherent() {
    loom::model(|| {
        let ring = Arc::new(RingBuffer::with_capacity(2));
        let (r1, r2) = (Arc::clone(&ring), Arc::clone(&ring));
        let producer = loom::thread::spawn(move || r1.push(7));
        let consumer = loom::thread::spawn(move || r2.pop());
        producer.join().unwrap();
        consumer.join().unwrap();
        // assert the ring's invariant here
    });
}
```

```bash
RUSTFLAGS="--cfg loom" cargo test --release -- --test-threads 1
```

Loom walks every interleaving its model allows up to `LOOM_MAX_PREEMPTIONS`, including ones a real
scheduler would rarely produce, and replays a failing schedule deterministically. That is strong
evidence within the bound, not a proof for unbounded executions.

Limits:
- Slow; each `loom::model` explores many schedules. Keep tests tiny: 2-3 threads, a few ops each.
- One machine only; no distributed systems.
- No UB detection inside `unsafe` like miri. **Run both: miri for memory safety, loom for schedules.**
- No direct `tokio` support: loom replaces std sync primitives, and tokio's are separate.

## Scoped threads and thread-locals

`std::thread::scope` joins every thread before returning, so a few short-lived threads can borrow
local data with no `Arc` and no `'static`:

```rust
let (head, tail) = records.split_at(records.len() / 2);
let (a, b) = std::thread::scope(|s| {
    let h = s.spawn(|| total_amount(head));
    let t = s.spawn(|| total_amount(tail));
    (h.join(), t.join()) // Result<_, panic payload>: panics surface here
});
```

For data parallelism over a collection, `rayon`'s `par_iter()` is simpler. Per-thread scratch (a
reusable buffer, a per-thread RNG) is `thread_local!` with `Cell` / `RefCell`, never `static mut`:

```rust
thread_local! {
    static ENCODE_BUF: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}
ENCODE_BUF.with_borrow_mut(|b| { b.clear(); serialize_into(b, &invoice) });
```

## Send and Sync

`T: Send`: a `T` may move to another thread. `T: Sync`: a `&T` may be shared across threads. Both are
auto-derived when all parts have them; hand-written `unsafe impl Send/Sync` is needed only for raw
pointer types and FFI handles.

```rust
struct ScannerHandle { device: *mut ScannerDevice }

// SAFETY: the vendor SDK documents that a ScannerDevice may move between
// threads as long as callers synchronize concurrent use themselves.
unsafe impl Send for ScannerHandle {}
// Deliberately no Sync: an opened device is single-threaded.
```

"`T: Send` is not satisfied" usually means a raw pointer, an `Rc` (use `Arc`) or a `RefCell` (use
`Mutex`).

## Common mistakes

1. **`std::sync::Mutex` guard across `.await`**: compiles, deadlocks under `current_thread`.
2. **`Arc::clone` in a tight loop**: cheap, not free; pass `&Arc<T>` where possible.
3. **`Mutex<HashMap<K, V>>` for hot reads**: use `RwLock` or `Arc<dashmap::DashMap>`.
4. **`Ordering::Relaxed` for happens-before publication**: needs `Release`/`Acquire`; verify with loom.
5. **Unbounded channels**: always a capacity. "It won't back up" means it will.
6. **Detached tokio tasks for fire-and-forget cleanup**: use `JoinSet` so panics surface.
7. **`std::mem::transmute` to fake `Send`/`Sync`**: write `unsafe impl` with a SAFETY comment; the
   transmute violates Stacked Borrows and breaks miri.
8. **Lock order inversion over two mutexes**: one global acquisition order everywhere; beyond three
   locks, use a single mutex around a struct.

## When lock-free is justified

Only if all hold:
1. Lock contention on the hot path is **measured**.
2. No existing library (crossbeam, atomic-queue, hazardous) fits.
3. You can write loom tests that pass.
4. You can write miri tests that pass.
5. Another engineer can review the algorithm.

Almost every "I'll write a lock-free queue" project fails (3) or (4). In doubt, take the lock and move
on.
