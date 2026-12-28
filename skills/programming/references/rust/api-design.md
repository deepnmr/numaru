# Designing a Public API

This file covers what callers see: names, conversions, traits, attributes, visibility and rustdoc.
Every rule serves one goal: a call site should read correctly without anyone opening the
implementation.

## Names tell cost and ownership

| Form | What it promises | From std |
|---|---|---|
| `as_x(&self) -> &X` | A borrowed view; nothing allocated | `str::as_bytes`, `PathBuf::as_path` |
| `to_x(&self) -> X` | A fresh owned value; may allocate or compute | `str::to_lowercase`, `Path::to_path_buf` |
| `into_x(self) -> X` | Consumes `self` and reuses its buffers | `String::into_bytes`, `Vec::into_boxed_slice` |
| `x(&self)` | Plain getter, never a `get_` prefix | `len()`, `name()`, `order_id()` |
| `get(&self, key)` | Lookup that may miss, returns `Option` | `HashMap::get`, `slice::get` |
| `iter()` / `iter_mut()` / `IntoIterator` | Shared, mutable and consuming iteration | provide only the ones the type needs |
| `is_x()` / `has_x()` / `can_x()` | A `bool` question phrased for the positive case | `is_empty()`, `has_children()` |

Casing: types, traits and enum variants in `UpperCamelCase`, with an acronym written as one word
(`HttpClient`, `Json`, never `HTTPClient`). Functions, modules and locals in `snake_case`.
Constants and statics in `SCREAMING_SNAKE_CASE`. Simple generics are `T`, `E`, `K`, `V`; lifetimes
are short (`'a`, `'de`). Return `impl Iterator<Item = T>` rather than a named iterator struct,
unless callers must name the type.

## Conversions

| Kind | Trait | Rule |
|---|---|---|
| Never fails and cannot break an invariant | `From<T>` | Implement `From`; `Into` comes free. Never implement `Into` by hand. |
| May fail | `TryFrom<T>` | `type Error` is a proper error type, never `()` and never `String`. |
| Parses text | `FromStr` | Goes through the same checked constructor as `TryFrom`. |
| Cheap borrowed view for a generic argument | `AsRef<T>` | Take `impl AsRef<Path>` only when callers truly pass several types; otherwise a plain `&Path` is simpler. |

A validated type offers only `TryFrom` / `FromStr`. An infallible `From` into it skips the
invariant (see `references/rust/type-state.md`). Units change through named methods such as
`to_pounds()`, never through `From`, so the conversion stays visible.

A generic parameter that exists only to convert, as in `fn new(label: impl Into<String>)`, hides an
allocation at the call site. Take `&str` or `String` explicitly, unless the constructor is often
called with both.

## Traits

- **Generics first, `dyn` for mixed sets.** `fn draw<C: Canvas>(c: &C)` is monomorphized and
  inlined. `&dyn Canvas` or `Box<dyn Canvas>` is for a collection of different implementors, or a
  deliberate code-size trade-off. `dyn` requires a pointer, but that pointer need not own a heap
  allocation: `&dyn Trait` is a borrow.
- **Associated type or generic parameter.** When each implementor has one natural output
  (`Iterator::Item`, the `Output` of a parser), use an associated type. A generic parameter
  (`From<T>`) is for traits that one type implements several times.
- **Few required methods.** Require only the methods that carry the contract, and give the rest as
  default methods built on top. A default must be correct for every implementor, not just handy.
- **Blanket impls bind you under semver.** A public `impl<T: Display> MyTrait for T` stops
  downstream crates, and your own later versions, from adding a more specific impl. Add one only
  when it is right for every `T`, permanently.
- **The orphan rule.** A foreign trait cannot be implemented for a foreign type. Wrap the type in a
  local newtype and implement the trait there. Do not add `Deref` to the inner type for
  convenience.
- **Seal closed sets.** A public trait that only you may implement uses the sealed-trait pattern
  (the "Sealed Traits" section of `references/rust/type-state.md`).
- **Put bounds on impls, not on structs.** `struct Index<K, V> { .. }` stays unbounded and
  `impl<K: Ord, V> Index<K, V>` carries the bounds, so no mention of `Index` has to repeat them.
- **Closures get the weakest bound.** `FnOnce` when called once, `FnMut` when called repeatedly
  with mutation, `Fn` for shared repeated calls. Return a closure as `impl Fn(..)`, and box it
  (`Box<dyn Fn(..)>`) only to store closures of different types side by side.

## Attributes that guard callers

- **`#[must_use]`** goes on builder methods returning `Self` (dropping the builder silently loses
  the settings), on pure constructors whose result being dropped is a bug, and on functions that
  exist only for their return value. `Result` is `must_use` already; do not stamp it on every
  function.
- **`#[non_exhaustive]`** goes on public enums and structs that will grow: error enums, config
  structs, event types. Downstream matches then need a `_` arm, and your next variant is not a
  breaking change. Keep a public enum exhaustive only when the closed set is itself the contract
  (`Ordering`). `exhaustive_enums` / `exhaustive_structs` from `references/rust/cargo-strict.md`
  make you take that decision.

## Visibility

Everything starts private. Widen by one step at a time, and only for a caller that actually
exists: private, then `pub(super)` (siblings), then `pub(crate)`, then `pub`. The `unreachable_pub`
lint reports `pub` items that nothing outside the crate can reach. Shape the public surface with
deliberate re-exports (`pub use crate::ledger::Ledger;` in `lib.rs`). Never `pub use module::*`: it
exports whatever a future edit happens to add.

## Rustdoc sections

Each public item has a doc comment (`missing_docs`). A public function that can fail, panic or is
`unsafe` carries the section its caller needs:

```rust
/// Splits a `name:amount` entry from a price list.
///
/// # Errors
///
/// Returns [`EntryError::NoColon`] if the entry contains no `:`.
///
/// # Examples
///
/// ```
/// # use pricing::{split_entry, EntryError};
/// # fn main() -> Result<(), EntryError> {
/// let pair = split_entry("widget:4.50")?;
/// assert_eq!(pair, ("widget", "4.50"));
/// # Ok(())
/// # }
/// ```
pub fn split_entry(entry: &str) -> Result<(&str, &str), EntryError> {
    entry.split_once(':').ok_or(EntryError::NoColon)
}
```

- `# Errors` on each public function returning `Result` (`missing_errors_doc`). `# Panics` for each
  reachable panic (`missing_panics_doc`). `# Safety` on each public `unsafe fn` or `unsafe trait`,
  listing every obligation the caller accepts.
- Examples use `?`, never `unwrap`. Lines that start with `# ` are compiled but hidden; put imports
  and the `fn main() -> Result` wrapper there.
- Refer to types with intra-doc links (``[`EntryError`]``). `RUSTDOCFLAGS="-D warnings" cargo doc`
  fails on a broken link, and `cargo test --doc` runs every example.
- The crate's front page may be its README: `#![doc = include_str!("../README.md")]`, which also
  turns the README's code blocks into doctests.
