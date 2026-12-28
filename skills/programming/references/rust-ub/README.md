# Hunting Undefined Behavior in Rust

Goal: find, classify, prove and remove every undefined behavior (UB) in Rust code. Miri is the
main instrument; other tools only cover what it cannot reach.

## Principles

1. **Miri first, always:** before reading `unsafe` code, before proposing a fix, after applying it. Its verdict is final.
2. **Classify before fixing.** Map each finding to one of the 14 categories in
   `references/rust-ub/ub-taxonomy.md`, so the fix hits the root cause and not a symptom.
3. **Prove the fix.** Done means Miri passes with the full paranoia flags. If Miri cannot run the
   test (FFI, I/O), done means the matching sanitizer passes.
4. **One bead per fix.** Each resolved UB instance is a "bead": a small, documented, proven change,
   handed over with its UB category, root cause, fix and Miri proof.

## The 14 categories

Details: `references/rust-ub/ub-taxonomy.md`.

| # | Category | Caught by Miri |
|---|----------|----------------|
| 1 | Aliasing violations (Stacked/Tree Borrows) | YES |
| 2 | Data races | YES |
| 3 | Use-after-free, dangling pointers | YES |
| 4 | Uninitialized memory | YES |
| 5 | Invalid values (broken type invariants) | YES |
| 6 | Misaligned pointer access | YES |
| 7 | Broken Pin guarantees | PARTIAL |
| 8 | UB at the FFI boundary | LIMITED |
| 9 | Wrong Send/Sync impls | YES (through the race) |
| 10 | Out-of-bounds access | YES |
| 11 | Provenance violations | YES (strict mode) |
| 12 | Double free, invalid free | YES |
| 13 | Library or unsafe contract violations | PARTIAL |
| 14 | Panics unwinding through extern "C" | PARTIAL |

## Workflow

### Phase 1: map the unsafe surface

Build a hit list: file, line, kind of `unsafe`, first risk rating (high, medium, low by taxonomy).

```bash
# unsafe blocks, fns and impls
rg 'unsafe\s*(fn|impl|{|\{)' --type rust -n
# hand-written Send/Sync
rg 'unsafe\s+impl\s+(Send|Sync)' --type rust -n
# transmutes, raw pointer casts and derefs
rg '(transmute|transmute_copy|from_raw|into_raw|as_ptr|as_mut_ptr|offset|add|sub|read|write|copy|ptr::null)' --type rust -n
# FFI edges
rg 'extern\s+"C"' --type rust -n
```

### Phase 2: Miri sweep (the critical phase)

Raise strictness level by level. Never skip one.

```bash
# Level 1: default model, Stacked Borrows
cargo +nightly miri test 2>&1

# Level 2: strict provenance + symbolic alignment
MIRIFLAGS="-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-backtrace=full" \
  cargo +nightly miri test 2>&1

# Level 3: full paranoia, the audit standard
MIRIFLAGS="-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-preemption-rate=0.1 -Zmiri-backtrace=full -Zmiri-disable-isolation" \
  cargo +nightly miri test 2>&1

# Level 4: Level 3 under Tree Borrows, a second aliasing model
MIRIFLAGS="-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check -Zmiri-preemption-rate=0.1 -Zmiri-backtrace=full -Zmiri-disable-isolation" \
  cargo +nightly miri test 2>&1
```

| Result | Meaning |
|--------|---------|
| Level 1 fails | Certain UB. Fix now. |
| Level 2 fails, Level 1 passed | Provenance or alignment UB. Fix. |
| Only Level 4 fails | Rare. Investigate: may be a Tree Borrows false positive, usually fragile aliasing. |
| All four pass | Miri-clean. Next: extra tools. |

### Phase 3: extra scans where Miri falls short

```bash
# custom atomics / concurrent code: loom
RUSTFLAGS="--cfg loom" cargo test --lib --release -- loom_tests 2>&1
# heavy FFI: AddressSanitizer on the host target
RUSTFLAGS="-Zsanitizer=address" cargo +nightly test -Zbuild-std --target $(rustc -vV | rg host | awk '{print $2}') 2>&1
# untrusted input parsers: five minutes of fuzzing
cargo +nightly fuzz run <target> -- -max_total_time=300 2>&1
```

### Phase 4: fix and prove, one finding at a time

1. Assign the taxonomy category.
2. Write the SAFETY comment first: what is wrong, what the fix must achieve.
3. Apply the smallest fix. No refactoring; touch only the UB.
4. Miri Level 3 or higher on the test that exposed it.
5. Miri Level 3 on the whole suite, for regressions.
6. Record the bead:

```
BEAD: [Category #] [Short description]
FILE: [path:line]
ROOT CAUSE: [one sentence]
FIX: [one sentence]
PROOF: Miri Level [N] pass — [command used]
```

### Phase 5: harden after the last bead

1. Add Miri to CI if absent. The GitHub Actions job is in
   `references/rust-ub/miri-sanitizers-loom.md`.
2. Keep each bead's original failing test as a `#[cfg(miri)]` regression test.
3. Every remaining `unsafe` block's SAFETY comment must name its taxonomy invariant.
4. Finish with one more clean full paranoia sweep.

## Any Rust task that touches unsafe

Outside audits too, whenever a changeset contains `unsafe`:

```
changeset has unsafe?
  no  -> continue as usual
  yes -> Miri Level 1
         fails  -> stop, classify, fix, prove, then resume
         passes -> Miri Level 2 (strict provenance)
                   fails  -> stop, classify, fix, prove, then resume
                   passes -> resume the original task
```

**Mandatory: every `unsafe` block gets Miri before it ships.**

## SAFETY comments

Every `unsafe` block needs a SAFETY comment at most 5 lines above it that (1) names the taxonomy
category it could trigger, (2) states the invariant that keeps it sound, and (3) says who or what
upholds that invariant (caller contract, type system, runtime check).

```rust
// SAFETY: [Category 4 — Uninitialized Memory]
// The fill loop above stores every one of the `count` invoices via `ptr::write`.
// It runs exactly `count` times, and `Batch::reserve` checked `count` against
// the buffer capacity. `assume_init` is therefore sound.
unsafe { invoices.assume_init() }
```

Reject: `// SAFETY: we know this is safe` (says nothing), `// SAFETY: this is fine because we
tested it` (tests never prove UB is absent), `// SAFETY: the caller ensures correctness` (which
invariant, which contract?), and a missing comment (fails outright).

## Audit report

```markdown
## UB Audit Report

**Scope:** [crate/module/file]
**Date:** [date]
**Miri:** [`cargo +nightly miri --version` output]

### Findings

| # | Class | Location | Severity | State |
|---|-------|----------|----------|-------|
| 1 | Uninit | src/ledger.rs:117 | High | Fixed (Bead #1) |
| 2 | Aliasing | src/queue.rs:58 | High | Fixed (Bead #2) |

### Beads

#### Bead #2: aliasing in queue compaction
- **Root cause:** `&mut` taken while a shared ref into the same slice was live
- **Fix:** the shared ref now ends before the mutable borrow starts
- **Proof:** `cargo +nightly miri test -- queue_compaction` passes Level 3

### Miri CI Status
- [ ] Miri in CI (Level 2 at least)
- [ ] SAFETY comments reviewed
- [ ] One regression test per bead
```

## Typical fixes

```rust
// Aliasing -> restructure borrows (or UnsafeCell).
// UB: pointer usable across the &mut
let head = orders.as_ptr();
let first = &mut orders[0];
// sound: no pointer spans the borrow
let first = &mut orders[0];

// Uninitialized -> MaybeUninit::write + assume_init.
// UB
let total: Totals = unsafe { std::mem::uninitialized() };
// sound
let total: Totals = unsafe {
    let mut slot = MaybeUninit::<Totals>::uninit();
    slot.write(Totals::zero());
    slot.assume_init()
};

// Provenance -> expose_provenance / with_exposed_provenance.
// UB: the integer round trip drops provenance
let back = (cursor as usize) as *const Entry;
// sound
let raw_addr = cursor.expose_provenance();
let back = std::ptr::with_exposed_provenance::<Entry>(raw_addr);

// FFI -> validate at the boundary.
// UB: a null from C becomes &T
let handle = unsafe { open_invoice_store() };
// sound
let raw = unsafe { open_invoice_store() };
let handle = NonNull::new(raw).ok_or(StoreError::NullFromFfi)?;
```

Send/Sync: remove the manual impl and steer auto traits with `PhantomData`. Keep it only with a
proof that names the synchronization:

```rust
// SAFETY: [Category 9 — Send/Sync]
// The single non-Send field of Ledger is `*mut Journal`. Every access to the
// journal holds `self.guard: Mutex<()>`, which gives the happens-before edge
// that Send requires.
unsafe impl Send for Ledger {}
```

## When this applies

- The user asks for a "UB audit", "miri sweep", "unsafe audit", "soundness check", "rustonomicon
  audit" or "race hunt".
- You meet `unsafe` code in a Rust task, or Miri reported a failure to classify and fix.
- The user asks "is this sound?" about Rust code.

**Miri is mandatory. Its pass is the proof. Nothing `unsafe` ships without it.**
