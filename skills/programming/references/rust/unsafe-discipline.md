# Discipline for `unsafe`

Chris Allen's remark that "implementing a persistent memory arena in Rust was not hard" holds for a
reason. The unsafe surface is tiny, it sits behind a single newtype with a single constructor, and
each block has a SAFETY comment naming one concrete invariant. Once that shape exists, coding
agents repeat it mechanically.

## Three Parts, Always

All three are required for every `unsafe` block. There are no exceptions.

1. **A safe wrapper.** The crate's public API exposes no `unsafe fn` and no raw pointer types. A
   constructor callers need either does the work safely or is itself `unsafe` with a written
   contract.
2. **A SAFETY comment.** A `// SAFETY:` line no more than 5 lines above the `unsafe { ... }` block,
   saying which invariant holds and where it comes from. Vague wording ("safe because we
   checked") does not pass review.
3. **A miri proof.** A test that drives the unsafe path under `cargo +nightly miri nextest run`. If
   miri cannot reach the path (FFI, syscalls), supply another proof and put it behind a feature
   flag whose name ends in `-skip-miri`.

## The Wrapper Shape (modelled on `NonNull<T>`)

Chris Allen pointed at `std::ptr::NonNull<T>`. Copy that shape for each raw pointer, raw slice, raw
transmute or uninitialized-memory operation in your own code.

```rust
use core::marker::PhantomData;
use core::ptr::NonNull;

/// Pointer that is non-null, aligned, initialized and unaliased.
///
/// [`Self::new`] checks the invariants it can; [`Self::new_unchecked`] hands
/// them to the caller's contract. With a `LivePtr<T>` in hand, every public
/// method is safe to call.
#[derive(Debug)]
#[repr(transparent)]
pub struct LivePtr<T> {
    raw: NonNull<T>,
    _owns: PhantomData<T>,
}

// Types holding raw pointers are not Send/Sync automatically; choose explicitly.
// SAFETY: `LivePtr<T>` has no concurrency state of its own, so thread safety is
// exactly that of `T`. These bounds are the same as `Box<T>` uses.
unsafe impl<T: Send> Send for LivePtr<T> {}
unsafe impl<T: Sync> Sync for LivePtr<T> {}

impl<T> LivePtr<T> {
    /// Wraps `raw` once it passes the non-null and alignment checks. The
    /// initialization invariant cannot be checked here; callers must pass
    /// only pointers to memory already written.
    pub fn new(raw: *mut T) -> Option<Self> {
        if !raw.is_aligned() {
            return None;
        }
        // SAFETY: alignment was checked just above and `NonNull::new` rejects
        // null; the documented caller duty covers initialization.
        NonNull::new(raw).map(|raw| Self { raw, _owns: PhantomData })
    }

    /// Wraps a pointer the caller vouches for.
    ///
    /// # Safety
    ///
    /// - `raw` is not null.
    /// - `raw` is aligned to `align_of::<T>()`.
    /// - `*raw` is initialized when this is called.
    /// - While the result lives, no other `&T` or `&mut T` points at `*raw`.
    pub unsafe fn new_unchecked(raw: *mut T) -> Self {
        // SAFETY: non-null is the first item of this function's contract.
        Self { raw: unsafe { NonNull::new_unchecked(raw) }, _owns: PhantomData }
    }

    pub fn as_mut(&mut self) -> &mut T {
        // SAFETY: holding `&mut self` rules out any other alias of `raw` for
        // as long as the returned `&mut T` lives; the rest was established at
        // construction.
        unsafe { self.raw.as_mut() }
    }

    pub fn as_ref(&self) -> &T {
        // SAFETY: construction guarantees `raw` points at an initialized,
        // aligned, unaliased `T`. Borrowing through `&self` binds the result's
        // lifetime to `self`, and normal borrow rules enforce the remainder.
        unsafe { self.raw.as_ref() }
    }
}
```

What this one shape buys:

- No `LivePtr<T>` comes into being except through the checked path or by accepting the `unsafe`
  obligation openly.
- The raw pointer cannot leak: `as_ref` / `as_mut` give out safe references with correct
  lifetimes.
- Send/Sync cannot be granted by accident, because each `unsafe impl` is written out per bound.
- `#[repr(transparent)]` keeps the layout identical to `*mut T` for FFI without exposing the
  pointer.

## How a SAFETY Comment Reads

One comment, one invariant. The form:

```rust
// SAFETY: <the invariant upheld>: <how this code establishes it>.
```

These fail review:

```rust
// SAFETY: fine
// SAFETY: trust me, I know what this does
// SAFETY: callers never pass null
// SAFETY: covered by tests
```

These pass:

```rust
// SAFETY: `offset + count <= self.cap` was verified on line 112, and `self.base`
// came from the same allocator we read through now.

// SAFETY: `write_volatile` needs a non-null, aligned target; `self.reg` is a
// `LivePtr<u32>`, whose constructor established both.

// SAFETY: `&mut self` is held, so no reader runs concurrently. The slice
// borrow ends before the next `&self` borrow because its scope is closed
// explicitly right after use.
```

## The Persistent Memory Arena (Chris Allen's example)

A persistent memory arena (PMA) is a bump allocator on top of `mmap` that survives a process
restart. It is the textbook case of much `unsafe` behind one safe surface.

```rust
pub struct Arena {
    region: Mmap,         // `mmap(2)` through the safe `memmap2` wrapper
    cursor: AtomicUsize,  // bump offset; atomic in case of several writers
}

pub struct Slot<'a, T> {
    ptr: LivePtr<T>,
    _arena: PhantomData<&'a Arena>,
}

impl Arena {
    pub fn open(path: &Path, capacity: usize) -> std::io::Result<Self> { /* map, write header */ }

    pub fn put<T>(&self, item: T) -> Result<Slot<'_, T>, ArenaFull> {
        let layout = Layout::new::<T>();
        let start = align_up(self.cursor.load(Acquire), layout.align());
        let end = start.checked_add(layout.size()).ok_or(ArenaFull)?;
        if end > self.region.len() { return Err(ArenaFull); }
        // compare-and-swap the cursor to `end`, retry when contended
        // ... left out here ...

        // SAFETY: `start + layout.size() <= self.region.len()` was shown above.
        // The arena owns the mapping exclusively while it holds the bump;
        // `align_up` aligned `start` to `layout.align()`, and the successful CAS
        // means no other writer saw this offset.
        let ptr = unsafe { self.region.as_mut_ptr().add(start) }.cast::<T>();
        // SAFETY: `ptr` is non-null (map base plus offset), aligned (above) and
        // exclusive (CAS), and it is initialized by this very write.
        unsafe { ptr::write(ptr, item) };

        // SAFETY: the invariants above still hold; the initialized pointer goes
        // into the safe handle, which controls all later access.
        Ok(unsafe { Slot::new_unchecked(ptr, self) })
    }
}
```

Three `unsafe` blocks with three SAFETY comments, and a safe handle comes out the other end. From
then on the agent works with `Slot<T>`, never `*mut T`.

## Running Miri

The miri toolchain is a global install. If it is missing, tell the user to run:

```bash
rustup toolchain install nightly --component miri,rust-src
```

Then on every change that touches `unsafe`:

```bash
export MIRIFLAGS="-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check"
cargo +nightly miri nextest run --all-features   # all features on
```

Miri finds what the borrow checker cannot:

- use after free
- double free
- reads of uninitialized memory
- pointers rebuilt from integers in violation of strict provenance
- false alignment claims (transmuting unaligned data)
- aliasing violations under Stacked Borrows or Tree Borrows
- data races (its model is single-threaded, yet it catches concurrent access through misused
  `UnsafeCell`)
- some atomic ordering bugs
- memory leaks (reported at exit by default; `-Zmiri-ignore-leaks` disables that)

## FFI Declarations in Edition 2024

Edition 2024 makes FFI unsafety visible where the item is declared:

```rust
use core::ffi::{c_char, c_int};

// SAFETY: on every target we build, these signatures match <stdlib.h> and <string.h>.
unsafe extern "C" {
    /// The caller must pass a valid NUL-terminated string.
    pub unsafe fn strlen(s: *const c_char) -> usize;
    /// No preconditions, so safe code may call it.
    pub safe fn labs(n: core::ffi::c_long) -> core::ffi::c_long;
}

// The attribute is unsafe in itself: a clashing symbol name is UB.
#[unsafe(no_mangle)]
pub extern "C" fn billing_abi_level() -> c_int { 2 }
```

- Edition 2024 rejects a plain `extern "C" { ... }` block outright. Write `unsafe extern` and mark
  every item either `safe fn` (callers have no obligations) or `unsafe fn`. Marking an item `safe`
  is a promise on behalf of every caller; if unsure, make it `unsafe`.
- `#[no_mangle]`, `#[export_name]` and `#[link_section]` are spelled `#[unsafe(...)]`.
- A panic unwinding out of an `extern "C"` function aborts the process (1.81+). Catch it at the
  boundary with `std::panic::catch_unwind` and return an error code. Use `extern "C-unwind"` only
  when the foreign side is built to unwind.

## Uninitialized Memory

Memory that is not yet a valid `T` can only be held as `MaybeUninit<T>`. `mem::uninitialized()` is
always wrong. `mem::zeroed()` is UB for any type whose all-zero bit pattern is invalid: references,
`NonZero*`, enums carrying `bool`, most `repr(Rust)` structs. Build an uninitialized array as
`[const { MaybeUninit::<T>::uninit() }; N]`, fill each element with `MaybeUninit::write`, then
convert once, with a SAFETY comment saying that all `N` elements have been written.

## When Miri Cannot Run the Code

Some paths are closed to miri: most syscalls outside a curated allowlist, real network I/O,
`std::process` calls, OS-specific FFI, hardware-specific intrinsics on non-x86 targets. Proceed in
five steps:

1. **Isolate.** Move the code miri cannot run into its own module behind
   `#[cfg(feature = "ffi-real")]` or a similar flag.
2. **Fake the boundary.** Below the FFI line, write a safe Rust stand-in (a "disk" backed by
   `Vec<u8>`, a fake clock, an in-memory socket pair) and expose it as a trait that production code
   uses.
3. **Run the fake under miri.** It exercises the same logic without the syscall. If that logic is
   unsafe, say raw pointer work on the fake disk buffer, miri finds the bug.
4. **Run the real path with plain tests.** `cargo nextest run --features ffi-real`, without miri.
   What is left untested is just the syscall boundary.
5. **Document it.** The rustdoc gets a `# Safety` section with the obligations the FFI places on
   us and a `# Testing` section describing the fake-versus-real split.

## Loom for Concurrent Unsafe Code

Miri's single-thread model is not enough once `unsafe` is part of a concurrent algorithm (a
lock-free queue, hazard pointers, a custom Arc). Use `loom`:

```rust
#[cfg(not(loom))]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(loom)]
use loom::sync::atomic::{AtomicUsize, Ordering};

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[cfg(loom)]
    #[test]
    fn enqueue_races_dequeue() {
        loom::model(|| {
            let jobs = Arc::new(JobQueue::new());
            let producer = {
                let jobs = Arc::clone(&jobs);
                loom::thread::spawn(move || jobs.enqueue(7))
            };
            let consumer = {
                let jobs = Arc::clone(&jobs);
                loom::thread::spawn(move || jobs.dequeue())
            };
            producer.join().unwrap();
            consumer.join().unwrap();
        });
    }
}
```

Run it with `RUSTFLAGS="--cfg loom" cargo test --release`. Loom walks through the interleavings its
bounded model permits for the test. Together with miri on the single-thread paths this is strong
machine-checked evidence. It is not a proof over all executions.

## Rejected on Sight

Each of these fails review and fails CI:

- `unsafe { ... }` without a SAFETY comment in the 5 lines above it.
- Several unsafe operations in one block, e.g. `unsafe { op_a(); op_b(); }`. Split them, one SAFETY
  comment each. Clippy: `multiple_unsafe_ops_per_block`.
- A public `unsafe fn` whose rustdoc lacks a `# Safety` section.
- `std::mem::transmute` for anything except lifetime extension on an identical layout. Even then,
  prefer `core::mem::transmute_copy` or `bytemuck::cast` when the relayout is well defined.
- `std::ptr::read_unaligned` / `write_unaligned` with no comment on why aligned access cannot work.
- `from_raw_parts` / `from_raw_parts_mut` without showing that the pointer's provenance spans the
  whole slice.
- `Arc::get_mut_unchecked`; `Box::leak` used to escape ownership; `MaybeUninit::assume_init` on
  partly initialized data; `mem::uninitialized`; `mem::zeroed` on a type for which all-zero is not
  a valid value.
- `unsafe impl Send` or `unsafe impl Sync` on a type holding raw pointers, without a comment naming
  precisely which interior-mutability rule is kept.
- Any `unsafe` whose argument rests on "in practice this never happens".

## In One Line

> Wrap it once, prove it once, run it under miri, and never let `unsafe` leak out.

Deeper material: `references/rust-ub/README.md`, `references/rust-ub/ub-taxonomy.md`,
`references/rust-ub/miri-sanitizers-loom.md`.
