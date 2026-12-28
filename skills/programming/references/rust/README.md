# Rust: The Production Baseline

Rust as written in 2026: **every allocation visible, every invariant proven at compile time, no
cost the caller cannot see.** Type-state comes first, `unsafe` is out unless proven, and the code
stays safe no matter how much of it an agent produces.

## What This Rust Looks Like

Think of a Zig programmer's design, enforced by the Rust compiler. Allocations are explicit. Costs
are explicit. Invariants sit in the types. Cleanup is deterministic. Where Zig relies on the
author's discipline, Rust adds the borrow checker, lifetime analysis, trait bounds and `miri`.

Five pillars apply to every file. No exceptions.

| Pillar | What you do by default | Read |
|---|---|---|
| Explicit allocation | Arenas on hot paths; signatures take `&[T]` / `Cow` instead of `Vec` / `String`; `try_*` where allocation may fail | `references/rust/zero-cost-safety.md` §1 |
| Compile-time proof | `const fn` wherever const-eligible; `const { assert!(...) }` guards; const generics for sized buffers | `references/rust/zero-cost-safety.md` §2 |
| Zero hidden cost | Caller owns memory through slice APIs; no stray `.clone()` / `.to_string()`; `Cow` to postpone allocation | `references/rust/zero-cost-safety.md` §3 |
| Type-encoded invariants | A newtype per semantic unit; type-state for state machines; branded IDs | `references/rust/type-state.md` |
| Deterministic cleanup | `scopeguard::guard` as errdefer; `Drop` for RAII; defuse the guard on success to get rollback | `references/rust/zero-cost-safety.md` §5 |

Rust hands an agent two tools of outsized value:

1. **Bounded polymorphism through traits.** The constraints are real, checked by the machine, and
   they compose.
2. **Newtypes as coordinate spaces.** `Point<Screen>` and `Point<World>` are different types, so
   one cannot stand in for the other. That is the `euclid` crate idea. Apply it without mercy to
   money, durations, IDs, byte offsets, char offsets and paths anchored at different roots. All
   patterns: `references/rust/type-state.md`.

---

## Hard Rules for Every `.rs` File

### 1. `unwrap()` and `expect()` only in tests

```rust
// rejected
let rate = tariffs.get("standard").unwrap();

// accepted: add context and propagate
let rate = tariffs.get("standard").context("tariff table has no 'standard' entry")?;
```

Single exception: a failure that could only be a bug inside this crate, i.e. a proven invariant.
Write `.expect("<the invariant>")` and put `#[expect(clippy::expect_used, reason = "<why it cannot
fail>")]` on that statement. The clippy `expect_used` deny and `scripts/check-rust.mjs` accept that
exact form and nothing else.

**Throwing an error away also counts as handling it.** `let _ = fallible();` and a `.ok();` that
drops the error are banned (`let_underscore_must_use`). A best-effort call, such as cleanup in
`Drop` or a rollback on an error path, must log the error it is unable to return.

Libraries use typed errors ([thiserror](https://docs.rs/thiserror)). Binaries use ad-hoc errors
([anyhow](https://docs.rs/anyhow) or [color-eyre](https://docs.rs/color-eyre)). The full stack is
in `references/rust/libraries.md`.

### 2. `unsafe` requires a Miri proof

When `unsafe` cannot be avoided, miri is available, so run it, every time. **Read
`references/rust-ub/README.md` and every other file in `references/rust-ub/`**: they hold the UB
taxonomy, the Miri escalation protocol with its 4 strictness levels, and the fix-and-prove
workflow. Each `unsafe` block carries the three parts listed in
`references/rust/unsafe-discipline.md`: a safe wrapper, a `// SAFETY:` comment and a miri test.

```bash
cargo +nightly miri nextest run
```

### 3. Allocation is explicit; hot paths use an arena

**Hot loops must not be littered with `Box::new()` / `Vec::new()`.** An arena makes the allocation
scope visible and frees it in bulk. Recipes: `references/rust/zero-cost-safety.md` §1.

```rust
use bumpalo::Bump;

fn decode_invoice<'a>(arena: &'a Bump, bytes: &[u8]) -> Invoice<'a> {
    let lines = arena.alloc_slice_copy(&bytes[PREAMBLE_LEN..]);
    let meta = arena.alloc(decode_meta(bytes));
    Invoice { meta, lines }
}
// The arena belongs to the caller, and so does the moment its memory goes away.
// No per-object free happens.
```

An arena is too much for a simple CLI or a single allocation; `Vec` and `String` are fine there.
**Signatures still prefer borrowing:**

```rust
// rejected: the caller is forced to allocate
fn tidy(note: String) -> String { ... }

// accepted: the caller picks the allocation strategy
fn tidy(note: &str) -> Cow<'_, str> { ... }

// best on hot paths: no allocation at all, the caller hands in the buffer
fn tidy(note: &[u8], out: &mut [u8]) -> usize { ... }
```

### 4. Work out at build time what is known at build time

Lookup tables, size checks and buffer sizes are computed during compilation. Make a function
`const fn` when a `const` context needs it or when it is trivially const-eligible. Never twist
runtime logic just to make it const. Recipes: `references/rust/zero-cost-safety.md` §2.

```rust
// CRC-32 table built by the compiler; nothing happens at runtime.
#[expect(clippy::indexing_slicing, reason = "evaluated in const: a bad index fails compilation")]
const CRC32: [u32; 256] = {
    let mut out = [0u32; 256];
    let mut n: u32 = 0;
    while n < 256 {
        let mut acc = n;
        let mut bit = 0;
        while bit < 8 {
            acc = if acc & 1 == 0 { acc >> 1 } else { (acc >> 1) ^ 0xEDB8_8320 };
            bit += 1;
        }
        out[n as usize] = acc; // widening u32 -> usize, the single cast allowed in const
        n += 1;
    }
    out
};

// A wrong layout is a build failure, not a runtime surprise.
const _: () = assert!(std::mem::size_of::<LedgerHeader>() == 12, "LedgerHeader is 12 bytes");
```

Stack buffers with a size fixed at compile time use const generics:

```rust
struct Ring<T, const CAP: usize> {
    slots: [MaybeUninit<T>; CAP],
    start: usize,
    filled: usize,
}
```

### 5. Scope guards make cleanup deterministic on every path

This is Zig's `errdefer`, in Rust. Recipes: `references/rust/zero-cost-safety.md` §5.

```rust
use scopeguard::{guard, ScopeGuard};

fn publish(release: &Path) -> Result<(), PublishError> {
    let previous = capture_live_version()?;
    // errdefer: put the old version back if anything below fails
    let undo = guard(previous, |snap| {
        if let Err(error) = reinstate(&snap) {
            tracing::error!(%error, "could not reinstate previous release");
        }
    });

    push_release(release)?;
    smoke_test()?;

    ScopeGuard::into_inner(undo); // reached only on success: disarm
    Ok(())
}
```

### 6. Wire formats go through zerocopy

Binary parsing never uses hand-written `transmute` or pointer casts. Recipes:
`references/rust/zero-cost-safety.md` §4.

```rust
use zerocopy::{FromBytes, Immutable, IntoBytes, KnownLayout};

#[derive(FromBytes, IntoBytes, KnownLayout, Immutable)]
#[repr(C)]
struct FrameHead {
    signature: [u8; 4],
    revision: u8,
    options: u8,
    body_len: [u8; 2], // packed field as bytes; decode with from_le_bytes
}
```

### 7. Matches on your own enums are exhaustive

```rust
// rejected: a new variant disappears into the wildcard
match delivery {
    Delivery::Shipped => notify_shipped(),
    _ => notify_problem(),
}

// accepted: adding a variant forces this match to change
match delivery {
    Delivery::Shipped => notify_shipped(),
    Delivery::Lost => open_claim(),
    Delivery::Delayed => notify_delay(),
}
```

An external `#[non_exhaustive]` enum requires the `_` arm. Put a `tracing::warn!` inside it so a
new upstream variant gets noticed.

### 8. Type-state replaces runtime state checks

Never write `if self.state == State::Validated`. Each state is its own type and the compiler
rejects transitions that do not exist. Patterns: `references/rust/type-state.md`.

```rust
struct Invoice<S: InvoiceStage> { body: InvoiceBody, _stage: PhantomData<S> }
struct Drafted;
struct Approved;
struct Settled;

impl Invoice<Approved> {
    fn settle(self, transfer: Transfer) -> Result<Invoice<Settled>, SettleError> { ... }
}
impl Invoice<Drafted> {
    fn approve(self) -> Result<Invoice<Approved>, ApprovalError> { ... }
}
// There is no settle() on Invoice<Drafted>; the workflow is a compile-time fact.
```

### 9. Arithmetic and conversions say what overflow means

A bare `+` panics in debug builds and wraps in release, so it expresses nothing. Choose the
operation the domain actually wants, and convert with the trait that tells whether it can fail.

```rust
let sum = lhs.checked_add(rhs).ok_or(Error::Overflow)?;           // overflow = error
let gain = amp.saturating_add(boost);                             // stop at the limit
let next = cursor.wrapping_add(1) % SLOTS;                        // modular on purpose
let big = u64::from(narrow);                                      // lossless: From
let code = u16::try_from(input).map_err(|_| Error::Code(input))?; // may fail: TryFrom
weights.sort_by(f64::total_cmp);                                  // total order, NaN-safe
```

`as` is never used for numeric conversion. The only exception is a lossless widening inside
`const`, where `From` cannot be called (see `references/rust/zero-cost-safety.md` §2). Floats are
compared with a tolerance the domain picks, never with `==`. A value that is never zero is
`NonZeroU32`, and `Option<NonZeroU32>` takes no extra space.

---

## Default Crates

Decision tree, reasons and snippets: `references/rust/libraries.md`.

| Need | Crate | Reason |
|---|---|---|
| Async runtime | `tokio` | The ecosystem standard; patterns in `references/rust/async-tokio.md` |
| HTTP server | `axum` + `tower` | Typed extractors, tower middleware; stack in `references/rust/axum-stack.md` |
| CLI | `clap` derive + `color-eyre` | Typed arguments, readable errors; stack in `references/rust/clap-stack.md` |
| Serialization | `serde` + `serde_json` | Mandatory for every boundary type |
| Library errors | `thiserror` | Derives `Error` with no boilerplate |
| Binary errors | `anyhow` / `color-eyre` | Ad-hoc errors with rich context |
| Database | `sqlx`, compile-time checked | SQL problems surface at build time |
| Arena | `bumpalo` / `typed-arena` | Visible allocation scope; `references/rust/zero-cost-safety.md` §1 |
| Zero-copy parsing | `zerocopy` | Safe binary parsing without transmute; §4 of the same file |
| Scope guard | `scopeguard` | errdefer and defer; §5 of the same file |
| Stack collections | `smallvec` / `arrayvec` / `tinyvec` | Stack first, spill to heap; §3 of the same file |
| Bitfields | `bitfield` / `modular-bitfield` | Bit-packed flags; §4 of the same file |
| Testing | `proptest` + `insta` | Property and snapshot tests; `references/rust/proptest-insta.md` |
| Concurrency | `tokio::sync` / `parking_lot` | Channels first, locks second; `references/rust/concurrency.md` |

---

## Strict Cargo Setup

Each new project receives the lint configuration from `references/rust/cargo-strict.md`. This CI
gate is not negotiable; run the steps in order and stop at the first failure:

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
cargo nextest run
cargo test --doc
cargo +nightly miri nextest run   # add this step whenever unsafe code is present
```

---

## Review Checklist (After Writing, Every PR)

Walk this list after you write any Rust. Each row names where the fix lives.

| # | Check | Where |
|---|---|---|
| 1 | Signatures take `&[T]` / `&str` / `Cow` rather than owned types | `zero-cost-safety.md` §3 |
| 2 | Hot-path allocation goes through an arena (`bumpalo`), not scattered `Box` / `Vec` | `zero-cost-safety.md` §1 |
| 3 | Build-time-known values (tables, size checks, buffer sizes) are computed at compile time | `zero-cost-safety.md` §2 |
| 4 | Arithmetic states its overflow intent; numeric conversion uses `From` / `TryFrom` | rule 9 above |
| 5 | Binary parsing uses `zerocopy`, never `transmute` | `zero-cost-safety.md` §4 |
| 6 | Cleanup uses `scopeguard` or `Drop`, never hand-written `if err` cleanup | `zero-cost-safety.md` §5 |
| 7 | Each distinct semantic unit is a newtype, not a primitive alias | `type-state.md` |
| 8 | State machines are type-state, not a runtime `if state ==` | `type-state.md` |
| 9 | No `unwrap()` / `expect()` outside tests (invariant `expect` only under `#[expect(clippy::expect_used, reason)]`); no dropped `Result` | rule 1 above |
| 10 | Every `unsafe` has a SAFETY comment and a miri test | `unsafe-discipline.md`, `references/rust-ub/` |
| 11 | Matches on enums you own are exhaustive (no `_ =>`) | rule 7 above |
| 12 | Clippy pedantic reports zero warnings | `cargo-strict.md` |
| 13 | Every function with a nontrivial input domain has property tests | `proptest-insta.md` |
| 14 | Concurrency prefers channels, then locks, then atomics | `concurrency.md` |
| 15 | Async code uses `JoinSet` for structured concurrency; no lock guard, `watch` borrow or entered span lives across `.await` | `async-tokio.md` |
| 16 | Public API follows the naming, conversion and trait rules; `From` never skips a newtype invariant | `api-design.md` |
| 17 | A change made for performance comes with a before/after measurement | `libraries.md` (criterion) |

File names in this table are under `references/rust/`.

---

## Starting Dependencies: The Zero-Cost Safety Stack

New projects begin with these, next to the standard dependencies in
`references/rust/cargo-strict.md`:

```toml
# always present
scopeguard = "1"
zerocopy = { version = "0.8", features = ["derive"] }
bumpalo = { version = "3", features = ["collections"] }
smallvec = { version = "1", features = ["union", "const_generics"] }

# add on demand
# arrayvec = "0.7"                                       # fixed-capacity vec on the stack
# bitfield = "0.17"                                      # packed flag bits
# bytemuck = { version = "1", features = ["derive"] }
# modular-bitfield = "0.11"                              # bitfields with a richer API
# tinyvec = { version = "1", features = ["alloc"] }
# typed-arena = "2"                                      # arena for one element type
```

---

## Load on Demand

Read a file with `read` when the task touches its topic.

| File | Read it for |
|---|---|
| `references/rust/README.md` | This file: hard rules, default crates, review checklist |
| `references/rust/zero-cost-safety.md` | Arenas, allocators, const fn, comptime, zero-alloc APIs, bitfields, `repr`, scopeguard, errdefer, Zig-style patterns |
| `references/rust/type-state.md` | Newtypes, validated construction, type-state machines, branded IDs, phantom types |
| `references/rust/api-design.md` | Public API design: names, conversion traits, traits, `#[must_use]` and `#[non_exhaustive]`, visibility, rustdoc sections |
| `references/rust/macros.md` | `macro_rules!` hygiene, proc-macro crates (`syn` / `quote`), spanned compile errors |
| `references/rust/unsafe-discipline.md` | Any `unsafe` block: SAFETY comments, safe wrappers, miri proof |
| `references/rust/libraries.md` | Choosing crates, the crate decision tree, dependency audit |
| `references/rust/cargo-strict.md` | Project bootstrap, lint configuration, CI gate commands |
| `references/rust/async-tokio.md` | Async runtime, spawning, cancellation, `JoinSet`, `select!` |
| `references/rust/axum-stack.md` | HTTP services with axum + sqlx + tower + tracing |
| `references/rust/clap-stack.md` | CLI tools with clap derive + color-eyre + indicatif |
| `references/rust/concurrency.md` | Locks, atomics, channels, the loom model checker |
| `references/rust/proptest-insta.md` | Property tests, snapshot tests, round-trip invariants |
| `references/rust/one-liners.md` | `rust-script` one-liners, throwaway scripts, inline dependencies |
| `references/rust-ub/README.md` | Hunting UB: miri escalation, sanitizers, fuzzing |
| `references/rust-ub/ub-taxonomy.md` | The 14 UB categories and how each is detected |
| `references/rust-ub/miri-sanitizers-loom.md` | Miri flags, ASAN/TSAN/MSAN, loom, cargo-fuzz |

---

## How a Function Is Shaped

```rust
/// Says WHAT the function does in one line, not HOW.
///
/// # Errors
/// Returns `QuoteError::Malformed` if the input is not a valid quote.
fn price_quote<'a>(
    arena: &'a Bump,     // the allocator is explicit when an arena is used
    request: &[u8],      // borrowed input
    scratch: &mut [u8],  // the caller supplies the buffer
) -> Result<&'a Quote, QuoteError> {
    // ...
}
```

The reason: every cost is in plain sight at the call site. The arena lifetime is the allocation
scope, input is borrowed, the output buffer belongs to the caller and the error is typed. The
compiler checks all of it.

---

## When This Applies

Any time you write or change a `.rs` file or a `Cargo.toml`. Throwaway scripts are held to the same
standard: `rust-script` with the same lints and the same gates (see
`references/rust/one-liners.md`).

What you get: production hygiene with the ergonomics of a throwaway script, explicit allocation,
compile-time proof, no hidden cost, and safety that holds however much code the agent writes.
