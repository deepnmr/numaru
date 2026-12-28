# Rust library defaults and decision tree

The opinionated, production-audited 2026 stack: a reason and a reference snippet per crate, so
idioms need not be relearned.

## Async runtime: `tokio`

Default for all new work: the multi-thread runtime with its default worker count, unless a
measurement says otherwise (`references/rust/async-tokio.md`).

```rust
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();
    serve_forever().await
}
```

Avoid:
- `async-std`: unmaintained for ages; its crates.io downloads are historical inertia.
- `smol`: fine in embedded-like niches; elsewhere the ecosystem is on tokio.
- Mixing runtimes in one binary. Pick one.

## Errors: `anyhow` for apps, `thiserror` for libraries

Applications return `anyhow::Error`, adding `.context("...")` at each layer that adds meaning.
Libraries expose `#[derive(thiserror::Error)]` enums with `#[non_exhaustive]`.

```rust
// --- application ---
use anyhow::Context as _;

pub async fn read_tariffs(file: &Path) -> anyhow::Result<Tariffs> {
    let raw = tokio::fs::read_to_string(file)
        .await
        .with_context(|| format!("reading tariffs from {}", file.display()))?;
    toml::from_str(&raw).with_context(|| format!("parsing tariffs at {}", file.display()))
}

// --- library ---
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum LedgerError {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("input ended while reading {section}")]
    Truncated { section: &'static str },
    #[error("line {line}: wanted {wanted}, got {got}")]
    BadToken { wanted: &'static str, got: String, line: usize },
}
```

- `#[non_exhaustive]`: adding a variant does not break downstream `match`.
- `#[error(transparent)]`: a wrapper variant forwards `Display` and cause to the inner error.
- Keep the cause chain: wrapped errors are marked `#[from]` or `#[source]`, so `anyhow`'s
  `{error:#}` and reporters print every layer.
- Messages: lowercase, no trailing period, since they are composed into `context: cause` chains.

## CLI: `clap` derive

```rust
use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(author, version, about, long_about = None)]
struct Opts {
    #[command(subcommand)]
    action: Action,

    /// Settings file location
    #[arg(short, long, env = "BILLING_CONFIG", default_value = "config.toml")]
    config: PathBuf,

    /// Verbosity, repeatable (-v, -vv, -vvv)
    #[arg(short, long, action = clap::ArgAction::Count)]
    verbose: u8,
}

#[derive(Subcommand, Debug)]
enum Action {
    /// Apply schema migrations
    Migrate {
        #[arg(long)]
        dry_run: bool,
    },
    /// Start the HTTP server
    Serve {
        #[arg(short, long, default_value_t = 8080)]
        port: u16,
    },
}
```

Avoid `structopt` (deprecated, merged into clap), `argh` (less ergonomic), `pico-args` (only if
binary size beats DX).

## Logging: `tracing` + `tracing-subscriber`

Not `log` + `env_logger`: only `tracing` has spans (context that follows async tasks) and
structured fields.

```rust
use tracing::{info, instrument, warn};
use tracing_subscriber::{fmt, EnvFilter};

fn setup_logging() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn,hyper=warn"));
    fmt()
        .compact()
        .with_env_filter(filter)
        .with_line_number(true)
        .with_target(false)
        .with_thread_ids(true)
        .init();
}

#[instrument(skip_all, fields(invoice_id = %invoice.id))]
async fn settle_invoice(db: &Pool, invoice: &Invoice) -> anyhow::Result<()> {
    if invoice.is_void() {
        warn!(reason = "void", "not settling");
        return Ok(());
    }
    info!("settling invoice");
    Ok(())
}
```

- `println!` becomes `info!` / `warn!` / `error!`; `eprintln!` becomes `tracing::error!`.
- `#[instrument]` records every non-skipped argument with `Debug`: a `&Customer` lands in the span
  whole, PII included. Default to `skip_all` and whitelist fields, as above.
- Secrets live in `secrecy::SecretString`, so an accidental `?value` prints `[REDACTED]`.
- A **library** emits events and spans but never installs a subscriber
  (`tracing_subscriber::…::init()`); only the binary chooses format and filter.

## Error display in binaries: `color-eyre`

Hook it in a binary's `main()` for pretty panics and `Result` output:

```rust
fn main() -> color_eyre::Result<()> {
    color_eyre::install()?;
    tracing_subscriber::fmt::init();
    entry()
}
```

Display layer for binaries only; libraries stay on `anyhow` / `thiserror`.

## Serialization: `serde` + `serde_json`

Default for data crossing a process boundary (file, network, IPC, database column).

```rust
// Message a newer sender may extend: keep fields we do not know.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PaymentEvent {
    pub order_id: OrderId,
    pub paid_at: jiff::Timestamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memo: Option<String>,
    #[serde(flatten)]
    pub unknown: HashMap<String, serde_json::Value>,
}

// Input whose schema is ours (config, our own API): typos must fail.
#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "snake_case")]
pub struct PlaceOrder {
    pub sku: Sku,                 // checked newtype, see references/rust/type-state.md
    #[serde(default)]
    pub memo: Option<String>,
}
```

Decide per type:

| Case | Attribute |
|---|---|
| schema you own (a typoed config key fails loudly) | `deny_unknown_fields` |
| payload a newer peer may extend | `#[serde(flatten)]` catch-all |
| both | not possible: serde rejects `deny_unknown_fields` with a `flatten` field |
| naming | `rename_all` matches the given wire schema, not a house style |
| enums | explicit: `#[serde(tag = "type")]`, or `tag` + `content` |
| `#[serde(untagged)]` | only for shapes unambiguous by construction; it tries variants in order and reports only "did not match any variant" |
| validated newtypes | `#[serde(try_from = "...")]` through the checked constructor (`references/rust/type-state.md`) |
| wire format differs (duration as seconds, timestamp as string) | `#[serde(with = "module")]` or the type's serde feature, not a hand-written parallel struct |

Other formats:
`serde_yaml` (YAML; its "deserialize anything" surface is a security trap, prefer JSON/TOML),
`toml` (config), `rmp-serde` (MessagePack, fast binary), `ciborium` (CBOR), `bincode 2` (smaller
binary; v2 needs no serde, interop still fine).

## HTTP client: `reqwest`

```rust
#[derive(serde::Deserialize)]
struct Release { tag_name: String, draft: bool }

let http = reqwest::Client::builder()
    .https_only(true)
    .pool_max_idle_per_host(8)
    .timeout(std::time::Duration::from_secs(30))
    .user_agent(concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION")))
    .build()?;

let latest: Release = http
    .get("https://api.github.com/repos/rust-lang/rust/releases/latest")
    .send().await?
    .error_for_status()?
    .json().await?;
```

`error_for_status()?` turns 4xx/5xx into `Err`. Always send a User-Agent. `https_only(true)` is a
soundness switch against accidental `http://` downgrade.

## Web framework: `axum`

```rust
use axum::{extract::State, response::Json, routing::get, Router};
use std::sync::Arc;

#[derive(Clone)]
struct Shared { db: sqlx::PgPool }

async fn ready(State(shared): State<Arc<Shared>>) -> Json<serde_json::Value> {
    let db_up = sqlx::query_scalar!("SELECT 1::int4").fetch_one(&shared.db).await.is_ok();
    Json(serde_json::json!({ "ok": db_up }))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();
    let pool = sqlx::PgPool::connect(&database_url()).await?;
    let routes = Router::new()
        .route("/health", get(ready))
        .with_state(Arc::new(Shared { db: pool }))
        .layer(tower_http::trace::TraceLayer::new_for_http())
        .layer(tower_http::compression::CompressionLayer::new());
    let socket = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
    axum::serve(socket, routes).await?;
    Ok(())
}
```

Avoid `actix-web` (legacy patterns, own runtime model), `warp` (filter explosion in real apps),
`rocket` (slow releases). Middleware: `tower-http` (trace, compression, CORS, timeout, request-id).

## Database: `sqlx` with compile-time checked SQL

```rust
use sqlx::PgPool;

#[derive(Debug, sqlx::FromRow)]
pub struct Order { pub id: uuid::Uuid, pub sku: String, pub placed_at: jiff::Timestamp }

pub async fn order_by_sku(pool: &PgPool, sku: &str) -> Result<Option<Order>, sqlx::Error> {
    sqlx::query_as!(
        Order,
        r#"SELECT id, sku, placed_at as "placed_at: jiff::Timestamp"
           FROM orders WHERE sku = $1"#,
        sku
    )
    .fetch_optional(pool)
    .await
}
```

`query_as!` checks SQL against a live database at compile time. For builds without one,
`cargo sqlx prepare` writes offline metadata; commit `.sqlx/`. Migrations: `sqlx migrate add
<name>` plus `sqlx::migrate!("./migrations").run(&pool).await?`.

Avoid `diesel` (sync-first, heavy DSL), bare `tokio-postgres` (no type checks) and `sea-orm` (more
magic, less control).

## Time: `jiff`

The 2025+ pick: one crate, sane defaults, civil time / instant / span kept apart.

```rust
use jiff::{Span, Timestamp, ToSpan, Zoned};

let started: Timestamp = Timestamp::now();
let deadline = started.checked_add(1.hour())?;
let in_seoul: Zoned = started.in_tz("Asia/Seoul")?;
let waited: Span = in_seoul - earlier.in_tz("Asia/Seoul")?;
```

Avoid `chrono` (old, generic-heavy API; time zones still painful) and `time` (split ecosystem,
weaker docs). `jiff` is the post-`chrono` consolidation.

## UUID: `uuid`, v7 for keys

```rust
use uuid::Uuid;

// v7: time-ordered, sortable, roughly monotonic (RFC 9562)
let order_id = Uuid::now_v7();
```

v7 for primary keys (better index locality), v4 is fine for nonces, never v1 (it leaks the MAC
address). Features: `uuid = { version = "1", features = ["v4", "v7", "serde"] }`.

## DataFrames and analytics: `polars`

Columnar data, joins, group-by, lazy plans:

```rust
use polars::prelude::*;

let revenue = LazyCsvReader::new("orders.csv")
    .finish()?
    .group_by([col("customer_id")])
    .agg([col("amount").sum().alias("total")])
    .sort(["total"], Default::default())
    .collect()?;
```

Same API shape as Python. Lazy by default; `.collect()` at the end.

## Channels

SPSC or bounded MPSC: `tokio::sync::mpsc` (async) or `flume` (sync + async). Broadcast:
`tokio::sync::broadcast`. Latest-value pub/sub: `tokio::sync::watch`. Oneshot:
`tokio::sync::oneshot`. Avoid `std::sync::mpsc` (sync only, fewer features); `crossbeam-channel` is
good but heavier, only for rendezvous semantics.

## Coordinate spaces and 2D math: `euclid`

```rust
use euclid::{default::Box2D, Point2D, Size2D};

struct MapSpace;
struct PixelSpace;

type MapPoint = Point2D<f32, MapSpace>;
type PixelPoint = Point2D<f32, PixelSpace>;

let tap: PixelPoint = Point2D::new(64.0, 480.0);
let depot: MapPoint = Point2D::new(12.5, 7.75);

// let wrong = tap + depot; // rejected: the units differ
```

Apply the same unit-tagging to your own domains (`references/rust/type-state.md`).

## Property tests: `proptest`

```rust
use proptest::prelude::*;

proptest! {
    #[test]
    fn sku_text_round_trips(raw in r"[a-zA-Z0-9_-]{1,50}") {
        let sku = parse_sku(&raw).unwrap();
        prop_assert_eq!(sku.to_string(), raw);
    }
}
```

Avoid `quickcheck` (older, clunkier). proptest has shrinking, a regression corpus and `criterion`
integration (`references/rust/proptest-insta.md`).

## Snapshot tests: `insta`

```rust
#[test]
fn usage_screen() {
    insta::assert_snapshot!(render_usage(&sample_args()));
}

#[test]
fn receipt_json() {
    insta::assert_json_snapshot!(sample_receipt());
}
```

`cargo insta review` reviews changed snapshots interactively. It needs `cargo-insta`; if missing,
tell the user `cargo install cargo-insta` instead of installing it yourself.

## Benchmarks: `criterion`

Works on stable (no nightly `#[bench]`).

```rust
use criterion::{criterion_group, criterion_main, Criterion};
use std::hint::black_box;

fn parse_catalog(c: &mut Criterion) {
    let catalog = include_str!("../samples/catalog.txt");
    c.bench_function("parse_catalog", |b| b.iter(|| parse(black_box(catalog))));
}

criterion_group!(benches, parse_catalog);
criterion_main!(benches);
```

`cargo bench`; HTML reports in `target/criterion/`. Compare with
`cargo bench -- --save-baseline main`, then `--baseline main`.

**Profile first, optimize second.** A speed change ships with its evidence: the benchmark or
profile (`cargo flamegraph`, `samply`) that found the hot spot, plus before/after numbers on a
representative input. Source shape proves nothing: iterator chains, `#[inline]`, bounds checks and
`Iterator::chain` usually compile to the same code as the "optimized" rewrite. `#[inline(always)]`
and `#[cold]` only with a measured gain. `std::hint::black_box` keeps the timed work from being
optimized away.

## Concurrency model checking: `loom`

For lock-free or atomic-heavy code (channels, refcounts, hazard pointers):
`references/rust/concurrency.md`.

## Arena allocation: `bumpalo`

```rust
use bumpalo::Bump;

let arena = Bump::new();
let leaf = arena.alloc(TreeNode { weight: 7, parent: None });
let label: &str = arena.alloc_str("root");
// dropping `arena` frees everything in one go
```

Parser nodes, ASTs, per-request scratch: a pointer bump per allocation, one free for the arena.
Measure the gain on your workload before claiming it.

## Browser WASM: the `gloo` crates

`gloo-net` for fetch, `gloo-storage` for localStorage; raw `web-sys` only for DOM-level APIs.

## Lazy statics: `std::sync::LazyLock` (since 1.80)

For values that cannot fail at runtime (a regex from a literal, a static table). Fallible setup
such as config loading goes in `main`, where `?` reports it. Pattern: once-init primitives in
`references/rust/concurrency.md`. Avoid `lazy_static!` (macro-heavy, predates std) and `once_cell`
(now std `LazyLock` / `OnceLock`).

## Hash maps: std `HashMap`; a faster hasher only where measured

```rust
use std::collections::HashMap;

// trusted keys, and a profile shows hashing on the hot path
type QuickMap<K, V> = HashMap<K, V, foldhash::fast::RandomState>;
let mut hits: QuickMap<String, u64> = QuickMap::default();
```

- std's default (SipHash-1-3, random key) resists hash-flooding by attacker-chosen keys: keep it for
  any map fed by input.
- Trusted keys on a measured hot path: `foldhash` (`hashbrown`'s default) or `rustc-hash`
  (`FxHashMap`, integer keys). `rustc-hash` is predictable; never feed it untrusted keys.
- Upsert with `map.entry(key).or_insert(..)` / `.and_modify(..)`: one lookup instead of `get` +
  `insert`.
- Sorted iteration: `BTreeMap`. Insertion order in the contract: `indexmap::IndexMap`. Small keys,
  known small N: `Vec<(K, V)>` may beat both.

## File I/O: `tokio::fs` (async) or `std::fs` (sync utilities)

```rust
let raw = tokio::fs::read_to_string("orders.json").await?;
```

Large files: `tokio::fs::File` + `tokio::io::BufReader`. Random access: `memmap2` behind the
wrappers of `references/rust/unsafe-discipline.md`. Many small reads/writes (per line, per
record): `BufReader` / `BufWriter`, sync or async. `flush()` a `BufWriter` before dropping it;
`Drop` also flushes but must discard the error.

## Decision tree

```
What are you building?
├── HTTP server         → tokio + axum + sqlx + jiff + tracing
├── HTTP client         → reqwest (+ tokio)
├── CLI                 → clap + color-eyre + tracing + indicatif (progress) + dialoguer (prompts)
├── TUI                 → ratatui + crossterm
├── Background worker   → tokio; ETL → polars + duckdb
├── Game / graphics     → wgpu + winit + euclid (bevy if you want an engine)
├── WASM front-end      → leptos (or dioxus / yew) + wasm-bindgen + gloo
├── Embedded            → embassy (async on bare metal)
├── FFI to C / Python   → cxx (C++) / pyo3 (Python) / cbindgen (header generation)
└── Just a script       → rust-script (references/rust/one-liners.md)
```

In doubt, find the latest version on crates.io, then ask:
1. Maintained? (`cargo deny check` flags yanked or unmaintained crates.)
2. `serde` feature? (Boundary types always need serde.)
3. `tokio` integration? (No runtime mixing.)
4. Built on `tokio::io::AsyncRead` / `AsyncWrite`, the async I/O standard?
5. Safety-critical `unsafe`? Then did the author ship miri proofs?
