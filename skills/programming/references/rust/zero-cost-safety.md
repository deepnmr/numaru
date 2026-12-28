# Zero-Cost Safety: Zig's Ergonomics, Rust's Toolchain

Memory safety is a given in Rust. What this file adds is the *ergonomic* safety Zig is known for:
you control allocation explicitly, compute at compile time, design APIs with no hidden cost, lay
out bits precisely and clean up deterministically. None of it needs anything beyond the Rust
toolchain.

**Read this file for:** arenas, allocators, bumpalo, const fn, const generics, comptime, zero-alloc
and no-alloc code, slice-based APIs, `#[repr]`, packed structs, bitfields, scopeguard, errdefer,
RAII cleanup, Zig-style patterns.

---

## 1. Explicit Allocators and Arenas

In Zig every function receives `allocator: Allocator`. On stable Rust the closest match is an arena
crate: allocation scope becomes visible and everything is freed at once.

### bumpalo is the default arena

```rust
use bumpalo::Bump;

fn split_fields<'a>(arena: &'a Bump, record: &[u8]) -> Vec<&'a str> {
    // Everything allocated here lands in `arena`; its lifetime is the caller's call.
    // Dropping the arena releases all of it in a single step.
    let checksum = arena.alloc_slice_copy(&[9u8, 8, 7]);
    let field = arena.alloc_str("sku-001");
    vec![field] // the Vec lives on the heap, its items point into the arena
}

// The caller owns the arena and chooses when the memory ends.
let arena = Bump::new();
let fields = split_fields(&arena, b"...");
drop(arena); // one release, no per-item deallocation
```

**Good fit:** parsers, compilers, per-frame allocation in games, request-scoped web handlers, and
any hot loop where the cost of individual `Box` / `Vec` allocate-and-free shows up.

### typed-arena for a single element type

```rust
use typed_arena::Arena;

struct Category { code: u8, parents: Vec<&'static Category> } // simplified

let pool: Arena<Category> = Arena::new();
let top = pool.alloc(Category { code: 0, parents: vec![] });
// Every node shares the arena's lifetime; none is freed on its own.
```

**Good fit:** trees and graphs whose nodes all have one type and one lifetime.

### allocator_api on nightly: full parity with Zig

```rust
#![feature(allocator_api)]
use std::alloc::Global;

// A Vec generic over its allocator, the Zig way.
let buf: Vec<u8, &Bump> = Vec::new_in(&arena);

// Your own allocator to count, cap or redirect allocations
struct MeteredAlloc { backing: Global, allocations: AtomicUsize }
unsafe impl Allocator for MeteredAlloc { /* ... */ }
```

**Good fit:** allocator-generic data structures when you are on nightly anyway. Stable code uses
`bumpalo` directly.

### Choosing

| Situation | Pick |
|---|---|
| One item type, one shared lifetime | `typed-arena` |
| Mixed item types, one shared lifetime | `bumpalo` |
| Containers generic over the allocator | `allocator_api` (nightly) |
| Only want fewer allocations | `SmallVec` / `ArrayVec` / `tinyvec` (stack first) |

### Dependencies

```toml
# arenas and stack-first collections
bumpalo = { version = "3", features = ["collections"] }
smallvec = { version = "1", features = ["union", "const_generics"] }
tinyvec = { version = "1", features = ["alloc"] }
typed-arena = "2"
```

---

## 2. Compile-Time Computation: const fn, const generics, proc macros

Zig's `comptime` evaluates arbitrary code during compilation. Rust spreads that job over three
mechanisms.

### const fn: pure functions the compiler can run

```rust
const fn triangular(k: usize) -> usize {
    match k {
        0 => 0,
        _ => k + triangular(k - 1),
    }
}

const T_30: usize = triangular(30); // evaluated by the compiler: 465

// A table whose size and contents are fixed at build time
#[expect(clippy::indexing_slicing, reason = "evaluated in const: a bad index fails compilation")]
const SCRAMBLE: [u8; 256] = {
    let mut out = [0u8; 256];
    let mut b: u8 = 0;
    loop {
        out[b as usize] = b.wrapping_mul(13); // u8 -> usize only widens
        if b == u8::MAX { break; }
        b += 1;
    }
    out
};
```

Inside `const fn` you may use `if`, `match`, `loop` / `while` and mutable locals. On stable you may
**not** call trait methods there (`From`, `TryFrom`, `Iterator`). That is why a **lossless
widening `as` inside `const`** is the single numeric cast this skill accepts: loop in the narrow
type and widen only to index, as shown, so nothing can truncate. For inline compile-time checks use
`const { }` blocks (Rust 1.79+):

```rust
fn checksum<const LEN: usize>(block: &[u8; LEN]) -> u32 {
    const { assert!(LEN > 0, "LEN must not be zero") }; // fails the build when LEN == 0
    // ...
}
```

### const generics: values at the type level

```rust
#[derive(Debug)]
struct Scratch<const CAP: usize> {
    bytes: [u8; CAP],
    used: usize,
}

impl<const CAP: usize> Default for Scratch<CAP> {
    fn default() -> Self { Self::new() }
}

impl<const CAP: usize> Scratch<CAP> {
    const fn new() -> Self {
        Self { bytes: [0; CAP], used: 0 }
    }

    fn append(&mut self, b: u8) -> Result<(), ScratchFull> {
        let cell = self.bytes.get_mut(self.used).ok_or(ScratchFull)?;
        *cell = b;
        self.used = self.used.saturating_add(1); // get_mut succeeded, so used < CAP
        Ok(())
    }
}

// Scratch<64> and Scratch<4096> are different types to the compiler.
let tiny: Scratch<64> = Scratch::new();
let roomy: Scratch<4096> = Scratch::new();
```

### proc macros: generating code (Zig's comptime type creation)

When `const fn` cannot do it, for example generating struct fields, impl blocks or derive logic,
use a proc macro. Crate layout, `syn` / `quote`, building identifiers and spanned errors are in
`references/rust/macros.md`.

| You need | Use |
|---|---|
| A value computed at compile time | `const fn` |
| A type parameterized by a value | const generics |
| New types or impls generated | proc macro (derive or attribute) |
| String processing at compile time | proc macro |
| Arithmetic at the type level | `typenum` / `generic-array` (rare) |

---

## 3. APIs That Allocate Nothing: No Hidden Cost

Zig's stance is no operator overloading, no hidden allocation, every cost visible. Rust gets there
through discipline.

### Slice APIs: memory belongs to the caller

```rust
// poor: the return type hides an allocation
fn shout(text: &str) -> String {
    text.to_uppercase()
}

// good: the caller passes the output buffer, nothing is allocated
fn shout(text: &[u8], out: &mut [u8]) -> usize {
    for (src, dst) in text.iter().zip(out.iter_mut()) {
        *dst = src.to_ascii_uppercase();
    }
    out.len().min(text.len()) // bytes written: zip ends at the shorter slice
}

// good: hand back borrowed data where possible
fn first_word(text: &str) -> Option<&str> {
    text.split_whitespace().next() // borrows from `text`, allocates nothing
}
```

### try_* when allocation may fail

```rust
// Allocation failure as a value, like a Zig allocator returning an error
let mut rows = Vec::new();
rows.try_reserve(500_000)?; // Result instead of a panic

// Box version:
let cell = Box::try_new(7)?; // nightly, or through allocator_api
```

### SmallVec and ArrayVec: stack first

```rust
use arrayvec::ArrayVec;
use smallvec::SmallVec;

// ArrayVec: fixed capacity, never touches the heap
let mut frame: ArrayVec<u8, 64> = ArrayVec::new();
frame.try_push(0x7f).map_err(|_| ScratchFull)?; // a typed error, not a panic

// SmallVec: inline while small, spills to the heap when it grows
let mut labels: SmallVec<[u8; 8]> = SmallVec::new();
labels.push(3); // stays on the stack up to 8 items
```

### Moving out of `&mut` with no clone

```rust
// Take the value and leave its Default; no clone, no Option juggling.
let queued = std::mem::take(&mut self.queued);               // Vec / String / HashMap
let session = self.session.take();                           // an Option<T> field
let prior = std::mem::replace(&mut self.phase, Phase::Idle);
```

When a `.clone()` exists only to please the borrow checker behind `&mut self`, one of these three
is nearly always the real answer.

### Reuse buffers and size them up front

- If the size is known, reserve it: `Vec::with_capacity(n)` / `String::with_capacity(n)`, or call
  `reserve(n)` before a batch `extend`.
- Inside a loop, lift a scratch buffer out of the loop and `clear()` it on each pass rather than
  allocating anew; `clear` keeps the capacity. Drop it or call `shrink_to` when a single outlier
  would otherwise hold on to a huge allocation.
- Write into an existing buffer with `write!(buf, ...)` (`use std::fmt::Write as _`) rather than
  creating intermediate `format!` strings. Pass `&str` literals when nothing is formatted.

Use these only on paths that a profile or benchmark proves hot. Everywhere else, the more readable
allocation is the better choice.

### Cow: allocate only once mutation is needed

```rust
use std::borrow::Cow;

fn strip_cr(text: &str) -> Cow<'_, str> {
    if !text.contains('\r') {
        return Cow::Borrowed(text); // passes through for free
    }
    Cow::Owned(text.replace('\r', "")) // allocation only on this branch
}
```

### `#![no_std]` discipline

For the tightest allocation control, use `#![no_std]`:

```rust
#![no_std]
extern crate alloc; // heap access is an explicit opt-in

use alloc::string::String; // chosen on purpose: this allocates
use alloc::vec::Vec;       // chosen on purpose: this allocates
```

The *mindset* carries over to `std` code too: signatures take `&[T]` instead of `Vec<T>`, `&str`
instead of `String`, `&Path` instead of `PathBuf`.

### Clippy and hidden allocations

The lint groups configured in `references/rust/cargo-strict.md` already turn on the allocation
lints: `unnecessary_to_owned` and `vec_init_then_push` (group `all`, denied), `redundant_clone`
(nursery) and `large_stack_arrays` (pedantic). Do not list them again under `[lints.clippy]`. A
per-lint `"warn"` beats the group setting and quietly turns a deny into a warning.

---

## 4. Bit-Level Layout: repr, Packed Structs, Bitfields

Zig offers `packed struct` with per-bit field control. Rust answers with `#[repr]` attributes and
bitfield crates.

### `#[repr(C)]`: a guaranteed C layout

```rust
#[repr(C)]
struct LedgerHeader {
    tag: [u8; 4],
    schema: u16,
    options: u16,
    entries: u32,
}
// C ABI layout: declaration order, C padding rules.
// Converting to and from byte arrays through zerocopy is safe.
```

### `#[repr(C, packed)]`: no padding at all

```rust
#[repr(C, packed)]
struct TelemetryHead {
    kind: u8,
    size: u16, // sits on an odd address, not 2-byte aligned
    crc: u32,
}
// Exactly 7 bytes, zero padding.
// Danger: `&self.size` is UB when unaligned. Read it with read_unaligned or use zerocopy.
```

Reading it safely:

```rust
use std::ptr;

impl TelemetryHead {
    fn size(&self) -> u16 {
        // SAFETY: `size` may be unaligned in a packed struct; read_unaligned has no alignment requirement.
        unsafe { ptr::read_unaligned(ptr::addr_of!(self.size)) }
    }
}
```

Better still, let zerocopy remove the hand-written `unsafe`:

```rust
use zerocopy::{FromBytes, Immutable, IntoBytes, KnownLayout};

#[derive(FromBytes, IntoBytes, KnownLayout, Immutable)]
#[repr(C, packed)]
struct TelemetryHead {
    kind: u8,
    size: [u8; 2], // byte arrays have alignment 1, so no alignment trap
    crc: [u8; 4],
}

impl TelemetryHead {
    fn crc(&self) -> u32 { u32::from_le_bytes(self.crc) }
    fn size(&self) -> u16 { u16::from_le_bytes(self.size) }
}
```

### bitfield: packing flags into bits

```rust
use bitfield::bitfield;

bitfield! {
    pub struct Access(u8);
    impl Debug;
    pub bool, may_view,   set_may_view:   0;
    pub bool, may_edit,   set_may_edit:   1;
    pub bool, may_delete, set_may_delete: 2;
    pub u8,   tier,       set_tier:       5, 3; // occupies bits 3..=5
}

let mut acl = Access(0);
acl.set_tier(4);
acl.set_may_view(true);
assert_eq!(acl.tier(), 4);
assert!(acl.may_view());
```

### modular-bitfield: a richer API

```rust
use modular_bitfield::prelude::*;

#[bitfield(bits = 16)]
#[derive(Debug)]
pub struct DeviceState {
    online: bool,     // 1 bit
    fault: B4,        // 4 bits
    #[skip] __: B3,   // 3 padding bits
    load: B8,         // 8 bits
}
```

### zerocopy: safe parsing without copies

```rust
use zerocopy::{FromBytes, Immutable, IntoBytes, KnownLayout, Ref};

#[derive(FromBytes, IntoBytes, KnownLayout, Immutable)]
#[repr(C)]
struct Envelope {
    marker: [u8; 4],
    body_len: u32,
}

fn read_envelope(buf: &[u8]) -> Option<&Envelope> {
    Ref::<_, Envelope>::from_prefix(buf).ok().map(|(env, _tail)| env.into_ref())
}
// No copy, no allocation, no unsafe: neither transmute nor a pointer cast.
```

### Dependencies

```toml
# layout and bit packing
bitfield = "0.17"
bytemuck = { version = "1", features = ["derive"] }  # an alternative to zerocopy
modular-bitfield = "0.11"
zerocopy = { version = "0.8", features = ["derive"] }
```

---

## 5. Scope Guards: errdefer and Deterministic Cleanup

Zig's `errdefer` cleans up on error paths only. Rust's `Drop` runs every time; `scopeguard` lets you
choose more precisely.

### scopeguard as errdefer

```rust
use scopeguard::{guard, ScopeGuard};
use std::fs;

fn write_report(target: &str) -> std::io::Result<()> {
    let handle = fs::File::create(target)?;
    // Zig's errdefer: should anything below fail, the half-written file goes away.
    let discard = guard((), |()| {
        if let Err(error) = fs::remove_file(target) {
            tracing::warn!(%error, target, "could not delete partial report");
        }
    });

    fill_report(&handle)?;
    verify_report(target)?;

    ScopeGuard::into_inner(discard); // success: disarm so no cleanup runs
    Ok(())
}
```

### defer! runs cleanup always (Zig's defer)

```rust
use scopeguard::defer;

fn in_workspace() -> anyhow::Result<()> {
    let workspace = tempfile::tempdir()?;
    defer! {
        // Runs on scope exit, whether we succeeded or not.
        // (The TempDir's own Drop also removes it; this only illustrates the pattern.)
        tracing::debug!(path = %workspace.path().display(), "workspace scope ends");
    }

    build_in(workspace.path())?;
    Ok(())
}
```

### Drop as RAII

```rust
#[derive(Debug)]
struct LockFile { at: std::path::PathBuf }

impl Drop for LockFile {
    fn drop(&mut self) {
        // drop() cannot return the error, so log it rather than lose it.
        if let Err(error) = std::fs::remove_file(&self.at) {
            tracing::warn!(%error, path = %self.at.display(), "lock file left behind");
        }
    }
}

impl LockFile {
    fn acquire(at: impl Into<std::path::PathBuf>) -> std::io::Result<Self> {
        let at = at.into();
        std::fs::File::create_new(&at)?;
        Ok(Self { at })
    }
}

// The file is removed automatically when `lock` leaves scope.
let lock = LockFile::acquire("/tmp/billing.lock")?;
```

### Drop order belongs to the contract

Locals are dropped in reverse order of declaration. Struct fields are dropped in declaration
order, first field first. If one resource has to outlive another (a transaction before the
connection it runs on, a worker handle before the channel it drains), write that down in code:
declare the dependent field first, or call `drop(x)` exactly where the dependency ends. Never lean
on an order the code does not spell out.

### The errdefer shape: disarm on success

The point of Zig's `errdefer` is cleanup on failure and *no* cleanup on success. The Rust form is
the guard plus `into_inner` shown in `references/rust/README.md` rule 5 and in `write_report`
above: create the guard right after acquiring the thing to undo, let every `?` trigger it, and
call `ScopeGuard::into_inner(guard)` as the last step before `Ok(())`. The closure logs a failed
rollback (for example "rollback failed; manual restore needed") instead of discarding it.

### Dependencies

```toml
scopeguard = "1"
tempfile = "3"  # temp files and dirs with RAII cleanup
```

---

## Zig Feature to Rust Pattern

| Zig | Rust | Effort | Section |
|---|---|---|---|
| Passing an allocator explicitly | `bumpalo` / `typed-arena` / `allocator_api` | Easy | §1 |
| `comptime` values | `const fn` plus `const { }` blocks | Easy | §2 |
| `comptime` type generation | proc macros (derive / attribute) | Medium | §2 |
| No hidden allocation | `#![no_std]`, slice APIs, `Cow` | A style decision | §3 |
| `packed struct` and bitfields | `#[repr(C, packed)]`, `bitfield`, `zerocopy` | Easy | §4 |
| `errdefer` | `scopeguard::guard` disarmed on success | Easy | §5 |
| `defer` | `Drop`, or `scopeguard::defer!` | Easy | §5 |

All of it fits in one toolchain. You keep Zig's explicitness **and** gain the borrow checker,
lifetime analysis, trait bounds and `miri`, which together are strictly stronger than either
language alone.

## When to Leave These Patterns Out

- **Arenas** are excessive for simple CLI tools that allocate once and quit.
- **Zero-alloc APIs** make code harder to read when the result is naturally owned. A function
  that logically returns a `String` should not be forced into a `&mut [u8]` output buffer.
- **`#[repr(packed)]`** is for wire formats and FFI only, never for ordinary domain types.
- **Scope guards** add nothing when the value's own `Drop` already cleans up (`tempfile::NamedTempFile`
  does).
- **`const fn` on everything?** No. Only where a `const` context needs it or it is trivially
  const-eligible. Do not bend logic to make it const.

The aim is **visible cost and explicit control**, not austerity. `String` and `Vec` are fine
wherever they are the right tool. Use the patterns above when allocation behavior affects
correctness or performance.
