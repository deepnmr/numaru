# Newtypes and Type-State

Nothing Rust offers a coding agent pays off more than this: put the invariants into the types and
the compiler turns wrong code away. The agent no longer has to *remember* a rule, because the rule
is part of the physics of the program.

## Two Patterns

1. **A newtype per semantic unit.** Money, IDs, byte offsets and coordinate spaces each get their
   own tuple struct. Meters cannot go where feet are expected, even if both are `f64` inside. This
   is the `euclid::Point<Screen>` versus `euclid::Point<World>` example Chris Allen pointed to.
2. **Type-state for state machines.** Skip the struct with a `status: enum { Draft, Validated,
   Persisted }` field and methods guarded by `if self.status == ...`. Give each state a type of its
   own. A transition is a method that consumes `self` and returns the next type, so an illegal
   transition cannot even be written.

## Newtype Recipes

### Domain IDs

```rust
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct InvoiceId(Uuid);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct CustomerId(Uuid);

impl CustomerId {
    pub fn as_uuid(&self) -> &Uuid { &self.0 }
    pub fn new() -> Self { Self(Uuid::now_v7()) }
}

impl InvoiceId {
    pub fn as_uuid(&self) -> &Uuid { &self.0 }
    pub fn new() -> Self { Self(Uuid::now_v7()) }
}

// bill(customer: CustomerId, invoice: InvoiceId) cannot be called with the two swapped.
```

With `#[serde(transparent)]` the JSON and SQL form is exactly that of a plain `Uuid`. The wrapper
exists only as compile-time discipline.

### Quantities tagged with phantom units

```rust
use core::marker::PhantomData;
use core::ops::{Add, Mul, Sub};

#[derive(Debug, Clone, Copy)]
pub struct Measure<Unit> {
    value: f64,
    _unit: PhantomData<Unit>,
}

// Unit tags: zero-sized and never constructed.
pub struct Kilograms;
pub struct Pounds;
pub struct Hours;

impl<U> Measure<U> {
    pub const fn new(value: f64) -> Self {
        Self { value, _unit: PhantomData }
    }
    pub fn value(self) -> f64 { self.value }
}

// Same unit plus same unit: fine.
impl<U> Add for Measure<U> {
    type Output = Self;
    fn add(self, other: Self) -> Self { Self::new(self.value + other.value) }
}

// Same unit minus same unit: fine.
impl<U> Sub for Measure<U> {
    type Output = Self;
    fn sub(self, other: Self) -> Self { Self::new(self.value - other.value) }
}

// Scaling by a plain number: fine.
impl<U> Mul<f64> for Measure<U> {
    type Output = Self;
    fn mul(self, factor: f64) -> Self { Self::new(self.value * factor) }
}

// Changing unit is an explicit, named method. Never From / Into between units.
impl Measure<Kilograms> {
    pub fn to_pounds(self) -> Measure<Pounds> {
        Measure::new(self.value * 2.204_62)
    }
}
```

Result:

```rust
let parcel: Measure<Kilograms> = Measure::new(12.0);
let pallet: Measure<Pounds> = Measure::new(400.0);
let total = parcel + parcel; // compiles
let total = parcel + pallet; // compile error: Measure<Kilograms> + Measure<Pounds>
```

Mixing units by accident is impossible. When a refactor changes the unit behind a quantity, every
place the type reaches fails to compile until it is fixed.

### Byte offsets and character offsets

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct CharOffset(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ByteOffset(pub u32);

impl ByteOffset {
    pub fn checked_add(self, by: u32) -> Option<Self> { self.0.checked_add(by).map(Self) }
}

// Going from one to the other needs the actual text.
pub fn to_char_offset(source: &str, at: ByteOffset) -> Option<CharOffset> {
    let end = usize::try_from(at.0).ok()?;
    let head = source.get(..end)?;
    u32::try_from(head.chars().count()).ok().map(CharOffset)
}
```

`fn excerpt(source: &str, from: ByteOffset, to: ByteOffset)` will not accept character offsets.
The classic UTF-8 boundary bug becomes a compile error.

### Currency

```rust
use rust_decimal::Decimal;

pub struct Eur;
pub struct Gbp;
pub struct Chf;

#[derive(Debug, Clone, Copy)]
pub struct Amount<Ccy> {
    value: Decimal,
    _ccy: PhantomData<Ccy>,
}

impl<C> Amount<C> {
    pub const fn new(value: Decimal) -> Self { Self { value, _ccy: PhantomData } }
}

impl<C> Add for Amount<C> {
    type Output = Self;
    fn add(self, other: Self) -> Self { Self::new(self.value + other.value) }
}

// There is deliberately no blanket From<Amount<A>> for Amount<B>. Converting
// requires an exchange rate value typed by both currencies.
pub struct FxRate<Src, Dst> {
    multiplier: Decimal,
    _src: PhantomData<Src>,
    _dst: PhantomData<Dst>,
}

impl<Src, Dst> Amount<Src> {
    pub fn exchange(self, rate: FxRate<Src, Dst>) -> Amount<Dst> {
        Amount::new(self.value * rate.multiplier)
    }
}
```

EUR plus GBP will not compile. Converting without a rate will not compile. A GBP-to-CHF rate cannot
be applied to a EUR amount.

### Paths anchored at different roots

```rust
use std::path::{Component, Path, PathBuf};

/// A path that is relative to the repository root, guaranteed.
#[derive(Debug, Clone)]
pub struct RepoRel(PathBuf);

/// A path that is relative to the cache directory, guaranteed.
#[derive(Debug, Clone)]
pub struct CacheRel(PathBuf);

impl RepoRel {
    pub fn new(path: impl AsRef<Path>) -> Result<Self, PathError> {
        let path = path.as_ref();
        if path.components().any(|part| matches!(part, Component::ParentDir)) {
            return Err(PathError::EscapesRoot);
        }
        if path.is_absolute() { return Err(PathError::NotRelative); }
        Ok(Self(path.to_path_buf()))
    }

    pub fn under(&self, repo_root: &Path) -> PathBuf {
        repo_root.join(&self.0)
    }
}
```

Path code now tells repository-relative and cache-relative paths apart in the type system. A
function that takes `RepoRel` refuses a `CacheRel`.

### Validated newtypes: one parse, on every path

A newtype that holds an invariant has a single way in. Its field is private and its only
constructor can fail.
Every other door (`FromStr`, serde, `TryFrom`) goes through that constructor, so no route yields an
unchecked value.

```rust
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Iban(String); // private field: outside code cannot write `Iban(text)`

#[derive(Debug, thiserror::Error)]
#[error("not a plausible IBAN: {0:?}")]
pub struct BadIban(String);

impl TryFrom<String> for Iban {
    type Error = BadIban;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        let plausible = text.len() >= 15
            && text.chars().take(2).all(|c| c.is_ascii_uppercase())
            && text.chars().all(|c| c.is_ascii_alphanumeric());
        if plausible { Ok(Self(text)) } else { Err(BadIban(text)) }
    }
}

impl From<Iban> for String {
    fn from(iban: Iban) -> Self { iban.0 }
}

impl std::str::FromStr for Iban {
    type Err = BadIban;
    fn from_str(text: &str) -> Result<Self, Self::Err> { Self::try_from(text.to_owned()) }
}
```

`#[serde(try_from = "String")]` makes deserialization perform the same check, so a JSON payload
cannot slip in a bad `Iban`. Never write `impl From<String> for Iban`: an infallible conversion
into a type that carries an invariant is a bypass.

## State Machines as Types

Model a value's lifecycle as a chain of types. Each transition eats the current state and returns
the following one.

### Builder for an outgoing webhook

```rust
pub struct Webhook<Step> {
    endpoint: String,
    secret: Vec<u8>,
    headers: HeaderMap,
    payload: Option<Vec<u8>>,
    _step: PhantomData<Step>,
}

pub struct NoEndpoint;
pub struct NoSecret;
pub struct Signed;

impl Webhook<NoEndpoint> {
    pub fn new() -> Self {
        Self {
            endpoint: String::new(),
            secret: Vec::new(),
            headers: HeaderMap::new(),
            payload: None,
            _step: PhantomData,
        }
    }
    pub fn endpoint(self, url: impl Into<String>) -> Webhook<NoSecret> {
        let Self { secret, headers, payload, .. } = self;
        Webhook { endpoint: url.into(), secret, headers, payload, _step: PhantomData }
    }
}

impl Webhook<NoSecret> {
    pub fn sign_with(self, key: &[u8]) -> Webhook<Signed> {
        let Self { endpoint, headers, payload, .. } = self;
        Webhook { endpoint, secret: key.to_vec(), headers, payload, _step: PhantomData }
    }
}

// Headers can be added at any step.
impl<S> Webhook<S> {
    pub fn header(mut self, name: HeaderName, value: HeaderValue) -> Self {
        self.headers.insert(name, value);
        self
    }
}

// deliver() exists only once both endpoint and secret are present.
impl Webhook<Signed> {
    pub async fn deliver(self, client: &Client) -> reqwest::Result<Response> { /* ... */ }
}
```

`Webhook::new().deliver(&client)` does not compile; the required steps must come first.
Autocomplete in the editor also offers only the steps that are legal next.

### File handles

```rust
pub struct Ledger<State> {
    fd: RawFd,
    _state: PhantomData<State>,
}

pub struct Open;
pub struct Locked;
pub struct Closed;

impl Ledger<Locked> {
    pub fn append(&mut self, entry: &[u8]) -> std::io::Result<usize> { /* ... */ }
    pub fn read_into(&mut self, buf: &mut [u8]) -> std::io::Result<usize> { /* ... */ }
    pub fn unlock(self) -> std::io::Result<Ledger<Open>> { /* ... */ }
}

impl Ledger<Open> {
    pub fn open(path: &Path) -> std::io::Result<Self> { /* ... */ }
    pub fn lock(self) -> std::io::Result<Ledger<Locked>> { /* flock */ }
    pub fn close(self) -> std::io::Result<Ledger<Closed>> { /* ... */ }
}

impl Ledger<Closed> {
    // Intentionally empty: a closed ledger can only be dropped.
}
```

Reading or appending without the lock does not compile. Closing while locked requires unlocking
first. A closed ledger has no methods and is unusable.

## Sealed Traits

Sometimes a trait should be implemented by a fixed set of types that the crate defines and no
downstream crate can extend. Seal it:

```rust
mod sealed {
    pub trait Sealed {}
}

pub trait Exporter: sealed::Sealed {
    fn export(&self, report: &Report) -> Vec<u8>;
}

pub struct Csv;
pub struct Parquet;
pub struct Xlsx;

impl sealed::Sealed for Csv {}
impl sealed::Sealed for Parquet {}
impl sealed::Sealed for Xlsx {}

impl Exporter for Csv     { fn export(&self, r: &Report) -> Vec<u8> { /* ... */ } }
impl Exporter for Parquet { fn export(&self, r: &Report) -> Vec<u8> { /* ... */ } }
impl Exporter for Xlsx    { fn export(&self, r: &Report) -> Vec<u8> { /* ... */ } }
```

Other crates cannot write `impl Exporter for TheirType`: that needs `sealed::Sealed`, and the
module is private. You get trait dispatch while keeping control over every implementation.

## Collections That Cannot Be Empty

```rust
#[derive(Debug, thiserror::Error)]
#[error("no elements given")]
pub struct NoElements;

#[derive(Debug)]
pub struct NonEmpty<T> {
    first: T,
    others: Vec<T>,
}

#[expect(clippy::len_without_is_empty, reason = "construction rules out the empty case")]
impl<T> NonEmpty<T> {
    pub fn from_vec(items: Vec<T>) -> Result<Self, NoElements> {
        let mut rest = items.into_iter();
        let Some(first) = rest.next() else { return Err(NoElements) };
        Ok(Self { first, others: rest.collect() })
    }

    pub const fn head(&self) -> &T { &self.first }
    pub fn len(&self) -> usize { self.others.len().saturating_add(1) }
}
```

A function that takes `NonEmpty<T>` can never be handed an empty list. `head()` returns `&T`, not
`Option<&T>`, so `match items.first() { Some(x) => ..., None => panic!(...) }` disappears for good.

## When a Newtype Is Wrong

- A one-off internal calculation whose unit stays inside one function and never crosses a boundary.
- A wrapper that changes neither behavior nor invariants compared with its inner type, such as a
  `struct Count(u32)` used in a single struct only.
- When `From` / `Into` conversions would be convenient but would defeat the point. If you catch
  yourself wanting `impl From<CustomerId> for Uuid`, you want a type alias, not a newtype.

A domain newtype never implements `Deref` to its inner type. That would expose again every method
the wrapper is meant to hide, and method resolution would silently pick the inner one. `Deref` is
for pointer-like wrappers (`Box`, guards, smart handles). A newtype exposes exactly the operations
it means to permit.

A newtype costs one tuple struct plus the impls you actually need. It pays for itself at about
three uses in different functions, or at the first use that crosses an API boundary.

## When Type-State Is Wrong

- The state space is small and transitions are trivial. `Option<T>` and `Result<T, E>` already are
  state machines.
- Type-state would push runtime branching up to the callers. If config decides between Open and
  Locked at runtime, you end up storing `Box<dyn LedgerLike>` anyway.
- The consumer does not know the state at compile time: heterogeneous collections, dynamic dispatch
  boundaries.

Then an ordinary enum-tagged state is right. The deciding question: **does the call site know the
state statically?** Yes means type-state. No means an enum with a tag.
