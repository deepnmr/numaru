# UB Detection Tools: Miri, Sanitizers, Loom, Fuzzing

Miri does the main work; the rest only covers ground Miri cannot reach.

## Miri

### What it does

An interpreter for MIR (mid-level IR): tests run in a VM that tracks every byte for validity,
provenance, alignment, initialization and aliasing. It is **deterministic** (same
input, same result) and finds UB that no amount of testing on real hardware would trigger.

### Why it is mandatory

It catches:

- 12 of the 14 UB categories (see `references/rust-ub/ub-taxonomy.md`).
- Aliasing violations that work on every platform today but that future optimizations may exploit.
- Data races under a tunable scheduling model.
- Provenance violations invisible on real hardware.
- **No false positives:** if Miri reports UB, it is UB.

### Getting it

Check with `cargo +nightly miri --version`. If missing, give the user these commands (do not
install toolchains yourself):

```bash
rustup install nightly
rustup component add --toolchain nightly rust-src miri
```

### Running it

```bash
cargo +nightly miri test               # default: Stacked Borrows, standard checks
cargo +nightly miri nextest run        # preferred when the project already uses nextest
cargo +nightly miri test -- test_name  # one test
cargo +nightly miri run                # a binary
```

### MIRIFLAGS

Set flags in the `MIRIFLAGS` env var. A UB audit turns on every strictness flag.

**Aliasing model.**

```bash
cargo +nightly miri test                                  # Stacked Borrows, the strict default
MIRIFLAGS="-Zmiri-tree-borrows" cargo +nightly miri test  # Tree Borrows: newer, more permissive, second pass
```

Stacked Borrows first, fix failures, then a separate Tree Borrows pass. The models are not nested:
Stacked Borrows is stricter on most reborrows, yet Tree Borrows rejects some code Stacked Borrows
accepts. Ship only when both are clean.

**Strict provenance** (**on in every audit**) catches `ptr as usize as *const T` round trips that
drop provenance. **Symbolic alignment** catches accesses aligned on your machine only by luck, not
by the type system. **Preemption rate** tunes race detection.

```bash
MIRIFLAGS="-Zmiri-strict-provenance" cargo +nightly miri test
MIRIFLAGS="-Zmiri-symbolic-alignment-check" cargo +nightly miri test
# higher preemption rate: more pressure on race conditions
MIRIFLAGS="-Zmiri-preemption-rate=0.5" cargo +nightly miri test
# no preemption: sequential and deterministic, finds fewer races
MIRIFLAGS="-Zmiri-preemption-rate=0" cargo +nightly miri test
```

**Full paranoia sweep (audits):** once as is, once more with Tree Borrows:

```bash
# pass 1: Stacked Borrows
MIRIFLAGS="-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-preemption-rate=0.1 -Zmiri-backtrace=full -Zmiri-disable-isolation" \
cargo +nightly miri test

# pass 2: same flags plus Tree Borrows
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-preemption-rate=0.1 -Zmiri-backtrace=full -Zmiri-disable-isolation" \
cargo +nightly miri test
```

**Isolation.** Default: no file I/O, network or system calls. Lift it for filesystem tests:

```bash
MIRIFLAGS="-Zmiri-disable-isolation" cargo +nightly miri test
```

Sparingly: isolation is a feature. I/O tests get a separate `#[cfg(not(miri))]` path.

### Limits

| Miri cannot | Use instead |
|-------------|-------------|
| run FFI or C code | ASAN, MSAN, Valgrind |
| run I/O-heavy tests (by default) | `-Zmiri-disable-isolation` or `#[cfg(not(miri))]` |
| explore every interleaving | loom |
| spot slow code (performance bugs) | criterion, flamegraph |
| execute inline assembly | skip it with `#[cfg(not(miri))]` |
| test OS-specific behavior | real hardware plus sanitizers |

### CI job (GitHub Actions)

```yaml
miri:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: dtolnay/rust-toolchain@nightly
      with:
        components: miri, rust-src
    - name: miri / stacked borrows, strict
      run: |
        MIRIFLAGS="-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-backtrace=full" \
        cargo +nightly miri test
    - name: miri / tree borrows, strict
      run: |
        MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-backtrace=full" \
        cargo +nightly miri test
```

### Gating tests Miri cannot run

```rust
// skip under Miri (FFI, I/O, inline asm)
#[test]
#[cfg_attr(miri, ignore)]
fn invoice_printer_talks_to_device() {
    // ...
}

// or swap the body
#[test]
fn checksum_matches_native_lib() {
    #[cfg(not(miri))]
    { /* real path, calls into the C library */ }
    #[cfg(miri)]
    { /* reduced path without FFI */ }
}
```

## Sanitizers

Compiler instrumentation: the real binary runs on real hardware with injected checks. Use them for
FFI, I/O-heavy code and integration tests.

| Sanitizer | Finds | Command |
|-----------|-------|---------|
| ASAN | use-after-free, buffer overflow, stack-use-after-return, double free, leaks | `RUSTFLAGS="-Zsanitizer=address" cargo +nightly test -Zbuild-std --target x86_64-unknown-linux-gnu` |
| ASAN on macOS | same | `RUSTFLAGS="-Zsanitizer=address" cargo +nightly test -Zbuild-std --target aarch64-apple-darwin` |
| TSAN | data races on non-atomic accesses between threads | `RUSTFLAGS="-Zsanitizer=thread" cargo +nightly test -Zbuild-std --target x86_64-unknown-linux-gnu` |
| MSAN | reads of uninitialized memory | `RUSTFLAGS="-Zsanitizer=memory -Zsanitizer-memory-track-origins" cargo +nightly test -Zbuild-std --target x86_64-unknown-linux-gnu` |
| UBSAN | integer overflow, misaligned access, null deref and other C/C++-style UB at the LLVM level | `RUSTFLAGS="-Zsanitizer=undefined" cargo +nightly test -Zbuild-std --target x86_64-unknown-linux-gnu` |

When to prefer them over Miri:

- **TSAN:** integration tests with real threads, I/O and FFI. For pure Rust, Miri's race detector
  is better.
- **MSAN:** FFI where C/C++ may hand uninitialized memory to Rust.

Their limits:

- Nightly plus `-Zbuild-std` (std rebuilt with instrumentation).
- MSAN needs ALL dependencies instrumented, C libs too: hard in practice.
- No aliasing detection; that is Miri's job.
- 2-15x runtime overhead.
- Linux best, macOS fine for ASAN, Windows minimal.

## Loom

Loom explores every thread interleaving of a bounded concurrent program. Mandatory for lock-free
and wait-free primitives.

**Use it for** `unsafe` code with atomics weaker than `SeqCst`, hand-written locks, lock-free
queues/stacks/other concurrent structures, and anywhere you chose `Relaxed`, `Acquire` or `Release`.

**Skip it for:**
- only `Mutex`/`RwLock` from std or `parking_lot`: the locks are sound, your usage is the question,
  and Miri plus TSAN cover it.
- async code: loom does not model async runtimes; use `tokio::test` plus Miri.

### Setup

```toml
[dev-dependencies]
loom = "0.7"
```

Pick the atomics by cfg:

```rust
#[cfg(not(loom))]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(loom)]
use loom::sync::atomic::{AtomicUsize, Ordering};
```

### A loom test

```rust
#[cfg(loom)]
mod loom_tests {
    use loom::sync::Arc;
    use loom::sync::atomic::{AtomicUsize, Ordering};
    use loom::thread;

    #[test]
    fn parallel_ticket_issue_counts_every_ticket() {
        loom::model(|| {
            let issued = Arc::new(AtomicUsize::new(0));
            let workers: Vec<_> = (0..2)
                .map(|_| {
                    let issued = Arc::clone(&issued);
                    thread::spawn(move || { issued.fetch_add(1, Ordering::SeqCst); })
                })
                .collect();
            workers.into_iter().for_each(|w| w.join().unwrap());
            assert_eq!(issued.load(Ordering::SeqCst), 2);
        });
    }
}
```

### Running

```bash
# loom tests only, selected by the cfg flag
RUSTFLAGS="--cfg loom" cargo test --lib -- loom_tests
# release build, since loom is slow
RUSTFLAGS="--cfg loom" cargo test --lib --release -- loom_tests
```

### Loom and Miri together

**Miri** checks one execution for UB (aliasing, validity, provenance); **loom** checks all
interleavings for correctness (ordering, atomicity). Lock-free code gets BOTH:

```bash
# 1. interleaving correctness
RUSTFLAGS="--cfg loom" cargo test --lib --release -- loom_tests
# 2. UB on each path
cargo +nightly miri test -- ticket_pool
```

## cargo-fuzz

Random inputs maximize coverage and surface crashes, panics and UB.

### Setup

If `cargo fuzz` is missing, tell the user to run `cargo install cargo-fuzz` (never install it
globally yourself). Then `cargo fuzz init` in the project.

```rust
// fuzz/fuzz_targets/parse_invoice.rs
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|bytes: &[u8]| {
    // Panics or UB in the parser show up as fuzzer crashes.
    let _ = billing::parse_invoice(bytes);
});
```

### Running

```bash
cargo +nightly fuzz run parse_invoice                        # until interrupted
cargo +nightly fuzz run parse_invoice -- -rss_limit_mb=4096  # ASAN run for memory bugs in unsafe code
cargo +nightly fuzz tmin parse_invoice artifacts/parse_invoice/crash-xxxxx  # shrink a crash
```

### From fuzz crash to Miri verdict

Shrink the input with `cargo fuzz tmin`, add it as a regression test, and run that under Miri to
tell a panic (safe) from UB (must fix):

```bash
cargo +nightly miri test -- fuzz_crash_0001
```

## Choosing a tool

| Code | Tools |
|------|-------|
| pure Rust, no FFI, no I/O | Miri (full paranoia); + loom for atomics/lock-free, + proptest for parsing/serialization, + cargo-fuzz for untrusted input |
| FFI | ASAN + MSAN on integration tests; Miri on the Rust side; cbindgen in CI for layout |
| I/O-heavy, no FFI | TSAN for thread safety; Miri with `-Zmiri-disable-isolation` where possible |
| anything else | Miri (full paranoia) |

Miri is always the default; the rest supplements it.

## The rule

> **If unsure, run Miri.** If it cannot run the code, test a variant it can run under Miri and the
> real code under sanitizers. No `unsafe` code ships without passing Miri.
