# The 14 Kinds of Rust UB

Every UB class known to rustc, Miri and the language reference. Hunt the whole surface. Each entry:
cause, typical triggers, what Miri sees, standard fix.

## 1. Aliasing (Stacked Borrows / Tree Borrows)

**Cause:** two pointers touch the same memory in a way the borrow model forbids, raw pointers in
`unsafe` included.

**Triggers:**
- A `&mut T` is created while another `&T` or `&mut T` to that place is alive.
- A raw pointer from a reference is used after that reference was invalidated (e.g. `&mut` retaken).
- `slice::from_raw_parts_mut` over regions that overlap.
- Interior mutation through an `UnsafeCell` that bypasses the `UnsafeCell` API.
- A `&T` cast to `*mut T` and written through, FFI included.

**Miri:** YES. Run both models: Stacked Borrows (default, stricter) and Tree Borrows
(`-Zmiri-tree-borrows`, newer, more permissive):

```bash
cargo +nightly miri test                                  # Stacked Borrows, stricter
MIRIFLAGS="-Zmiri-tree-borrows" cargo +nightly miri test  # Tree Borrows, relaxed
```

Passing Tree Borrows but failing Stacked Borrows means *probably* sound, *possibly* relying on
unspecified behavior. Fix it anyway: Stacked Borrows is the conservative bet.

**Fix:** all interior mutability goes through `UnsafeCell`. Never cast `&T` to `*mut T`. Get
mutable pointers from a `*mut T` produced by `UnsafeCell::get()` or `addr_of_mut!()`.

## 2. Data races

**Cause:** two threads hit the same non-atomic location, at least one writes, and no
happens-before edge orders them.

**Triggers:**
- `unsafe impl Send for T` where `T` holds a `*mut U` and nothing synchronizes it.
- `unsafe impl Sync for T` where `T` holds `Cell<T>` or `UnsafeCell<T>` and no lock.
- Several threads calling `std::ptr::write` into one allocation.
- A shared `&T` to a type with interior mutability that has no atomic or lock.

**Miri:** YES. Its race detector (on by default) reports races on non-atomic accesses. Add
preemptive scheduling stress:

```bash
MIRIFLAGS="-Zmiri-preemption-rate=0.1" cargo +nightly miri test
```

**Also use:** `loom` for every interleaving of lock-free algorithms; ThreadSanitizer (TSAN) for
integration tests Miri cannot run (I/O, FFI).

**Fix:** guard with `Mutex`, `RwLock` or an `AtomicXxx`. Never write `unsafe impl Sync` unless you
can point to the primitive that protects each mutable field.

## 3. Use-after-free and dangling pointers

**Cause:** a pointer or reference lives longer than its allocation.

**Triggers:**
- Handing out a reference to a local (the compiler stops most, raw pointers slip through).
- `Box::into_raw` followed by a manual `Box::from_raw` at the wrong time.
- A `Vec` reallocates and the pointers from `as_ptr()` / `as_mut_ptr()` go stale.
- A `Pin<Box<T>>` is unpinned and moved after its self-referential pointers were set.

**Miri:** YES. Allocation tracking flags the exact access.

**Fix:** references: the borrow checker. Raw pointers: tie validity to a lifetime with
`PhantomData<&'a T>` in the wrapper, or use an arena (`bumpalo`) so all pointers share one lifetime.

## 4. Uninitialized memory

**Cause:** reading memory that nothing ever wrote.

**Triggers:**
- `MaybeUninit::assume_init()` before every byte is written.
- `mem::uninitialized()`: deprecated, still compiles.
- Reading what `alloc::alloc(layout)` returned before writing to it.
- Struct padding read via `transmute` or raw pointer casts.
- `read_unaligned` over uninitialized bytes.

**Miri:** YES. Per-byte init tracking catches half-built structs, padding reads, early
`assume_init`.

**Fix:** use `MaybeUninit::zeroed()` where zeros are a valid start. Write every field before
`assume_init()`. Prefer `MaybeUninit::write()` to raw pointer writes. Never `transmute` a padded
struct unless the padding was zeroed.

## 5. Invalid values

**Cause:** a value breaks the validity invariant of its type.

**Triggers:** a `bool` other than 0 or 1; a `char` outside the Unicode scalar range; an enum
discriminant with no matching variant; a `NonZeroU32` holding 0; a null or dangling `&T` /
`&mut T`; a `str` with non-UTF-8 bytes; a null `fn` pointer.

**Miri:** YES. Validity checks run by default. For more strictness:

```bash
MIRIFLAGS="-Zmiri-strict-provenance" cargo +nightly miri test
```

**Fix:** validate before any transmute. Convert with `TryFrom` at boundaries. Never transmute into
an enum; write a checked conversion.

## 6. Misaligned access

**Cause:** dereferencing a pointer that does not meet the alignment of its type.

**Triggers:**
- `*const u8` cast to `*const u64` and dereferenced (alignment 1 becomes 8).
- References to `#[repr(packed)]` fields (the compiler warns; raw pointers bypass it).
- Parsing network buffers at arbitrary offsets.

**Miri:** YES. A misaligned read or write traps at once.

**Fix:** `read_unaligned` / `write_unaligned` for packed data. `bytemuck` or `zerocopy` for safe,
alignment-checked reinterpretation.

## 7. Broken `Pin` guarantees

**Cause:** a pinned value that depends on a stable address (self-referential types, intrusive
lists) gets moved.

**Triggers:**
- `mem::swap` through a `Pin<&mut T>` after an `unsafe` deref.
- An `Unpin` impl on a type that holds self-referential pointers.
- `Pin::new_unchecked` called by hand on memory that can move.

**Miri:** PARTIAL. It reports the resulting aliasing or use-after-free once the self-pointer is
used; a broken Pin contract whose pointer is never dereferenced goes unseen.

**Fix:** never `impl Unpin` for self-referential types. Project pins with `pin_project` or
`pin_project_lite`. Review each `Pin::new_unchecked`.

## 8. UB at the FFI boundary

**Cause:** foreign code does not behave as the Rust side of the ABI assumes.

**Triggers:**
- C hands back uninitialized memory that lands in a Rust `&T`.
- A `#[repr(C)]` layout that is wrong because padding varies by platform.
- A Rust `enum` passed to C without `#[repr(C)]` or `#[repr(i32)]`.
- A null pointer where C expects non-null, wrapped by Rust in `&T`.
- C writing through a pointer into Rust memory that Rust treats as immutable.
- A foreign function declared `safe fn` inside `unsafe extern` although it has caller
  preconditions (null, length, lifetime), so safe code can break them.
- `longjmp`/`setjmp` across Rust frames (unwinding UB).

**Miri:** LIMITED. No foreign code runs; only UB in Rust's handling of returned values shows.

**Also use:** AddressSanitizer (ASAN) and MemorySanitizer (MSAN) for real corruption on the foreign
side. Valgrind as the last resort.

**Fix:** validate every FFI result at the edge. `Option<NonNull<T>>` for nullable pointers,
`CStr`/`CString` for strings, `cbindgen` in CI to verify layout agreement. Wrap each foreign call
in a safe Rust function that checks its preconditions.

## 9. Wrong `Send` / `Sync` impls

**Cause:** a manual `Send` or `Sync` impl on a type that does not keep the promise.

**Triggers:**
- `unsafe impl Send for Wrapper(*mut T)` with a `T` that is not `Send`.
- `unsafe impl Sync for Wrapper(UnsafeCell<T>)` without a lock, atomic or other synchronization.
- A manual `Send` impl on a type that holds `Rc<T>` (`Rc` is explicitly `!Send`).

**Miri:** YES for the resulting race, if exercised: unsynchronized access from two threads trips
the race detector.

**Fix:** no manual `Send`/`Sync` without a SAFETY proof that names the synchronization. When
unsure, opt out of the auto traits with `PhantomData<*const ()>`.

## 10. Out-of-bounds access

**Cause:** indexing or pointer arithmetic leaves the allocation.

**Triggers:**
- `ptr.offset(n)` with `n` past the allocation size.
- `slice::from_raw_parts(ptr, len)` with an oversized `len`.
- Off-by-one errors in hand-rolled buffers.
- Integer overflow in a size computation that yields a too-small allocation.

**Miri:** YES, with bounds exact to the allocation.

**Fix:** compute sizes with `checked_add` / `checked_mul`. Pass only validated lengths to
`slice::from_raw_parts`. Prefer `get()` and iterators to raw pointer arithmetic.

## 11. Provenance violations

**Cause:** the pointer's provenance does not permit access to the target, even when the address is
numerically right.

**Triggers:**
- An integer turned into a pointer and dereferenced (`addr as *const T`).
- A pointer sent through `usize` and back (`ptr as usize as *const T`), which loses provenance.
- `ptr::from_exposed_addr` with no matching `ptr.expose_provenance()`.

**Miri:** YES in strict provenance mode:

```bash
MIRIFLAGS="-Zmiri-strict-provenance" cargo +nightly miri test
```

**Fix:** legitimate int/pointer round trips use `ptr::with_exposed_provenance` and
`ptr.expose_provenance()`. Avoid `as usize as *const T` entirely. On stable, use the `sptr` crate.

## 12. Double free and invalid free

**Cause:** an allocation is freed twice, or memory the allocator never gave out is freed.

**Triggers:**
- Two `Box::from_raw` calls on one pointer.
- A manual `dealloc` on memory already freed.
- A `ManuallyDrop` dropped by hand while the enclosing type drops it again.

**Miri:** YES. It traps immediately.

**Fix:** single ownership via RAII. Use `ManuallyDrop` with great care and document who owns the
drop. Never `Box::from_raw` two copies of one raw pointer.

## 13. Library and unsafe contract violations

**Cause:** breaking a documented safety invariant of an API (safe or unsafe) that its author relies
on for soundness.

**Triggers:**
- `Vec::set_len(n)` while the first `n` elements are not initialized.
- `String::from_utf8_unchecked` on bytes that are not UTF-8.
- Mutating a `HashMap` key after insertion. This breaks the hash invariant; it is not UB by itself
  but it is unsound, and Miri may catch what follows.
- A `BTreeMap` key whose `Ord` impl is broken (std assumes a total order).

**Miri:** DEPENDS. It sees downstream UB (e.g. uninitialized bytes read from a `Vec` with an
inflated len), not the broken contract itself when no memory-level UB follows.

**Fix:** read the `# Safety` section of each `unsafe fn` you call and restate the invariant in your
SAFETY comment. If unsure, use the safe API and pay its cost.

## 14. Unwinding through `extern "C"`

**Cause:** a Rust panic unwinds across a frame that uses the C calling convention.

**Triggers:**
- `panic!()` inside a `#[unsafe(no_mangle)] extern "C" fn` that C calls back.
- `unwrap()` inside an FFI callback.
- Foreign unwinding (C++ exceptions, `longjmp`) through a Rust frame declared `extern "C"`.

Since Rust 1.81 a panic reaching an `extern "C"` boundary aborts instead of unwinding into
foreign frames: not UB anymore, still a crash.

**Miri:** PARTIAL. Foreign unwinding is not modeled; the immediate UB at the FFI boundary can be
reported.

**Fix:** wrap every FFI entry point in `std::panic::catch_unwind` and return an error code. Use the
`extern "C-unwind"` ABI (stable since 1.71) only when both sides are built to let unwinding pass.

## Tools beside Miri, per category

| Tool | Categories |
|------|------------|
| ASAN | 3 use-after-free, 8 FFI, 10 out-of-bounds, 12 double free |
| MSAN | 4 uninitialized memory, 8 FFI |
| TSAN | 2 data races |
| UBSAN | 6 misaligned access |
| loom | 2 data races, 9 Send/Sync |
| Valgrind | 8 FFI |
| proptest, fuzzing | 13 library contracts |
| manual review | 7 Pin |
| none named (Miri only) | 1 aliasing, 5 invalid values, 11 provenance, 14 unwinding |

## What Miri covers

Miri catches 1-6 and 9-12 with high confidence; 7, 8, 13 and 14 need other tools or a manual
audit. It is the highest-leverage single tool: run it on every PR touching `unsafe`, and on the
full suite regularly.
