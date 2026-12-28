# proptest and insta: properties and snapshots

Every Rust project needs both next to its unit tests. proptest finds the inputs your cases never
tried; insta pins output shapes so they cannot change unnoticed.

## Picking the tool

| Goal | Tool |
|---|---|
| one behavior, one known input | `#[test]` with `assert_eq!` |
| every input of some shape behaves | `proptest!` |
| output structure survives refactors unchanged | `insta::assert_*_snapshot!` |
| parser / serializer round-trip | `proptest!` with the round-trip property |
| CLI help text, JSON response shape, `Debug` output | `insta::assert_snapshot!` |
| concurrency across all interleavings | `loom` (`references/rust/concurrency.md`) |

Use all three. Each catches a different class of bug.

## Test placement

- **Private behavior:** `#[cfg(test)] mod tests { use super::*; ... }` at the end of the module.
- **Public API:** `tests/*.rs`. Each file is its own crate that sees only `pub` items, so it breaks
  on contract changes, not on internal ones.
- **rustdoc examples:** doctests compile and run; a stale example fails the build.
  `cargo nextest run` skips them, so the gate also runs `cargo test --doc`. Use `?` in examples and
  hide setup in `# ` lines (rustdoc sections of `references/rust/api-design.md`).
- **Panics:** `#[should_panic(expected = "...")]` only when panicking is the documented contract
  (an out-of-range index on a slice-like type). Bad input that returns `Err` is asserted as that
  `Err`.
- **Environment and globals:** edition 2024 makes `std::env::set_var` `unsafe`: another thread may
  read the environment at the same time, and tests run on parallel threads. Inject configuration
  as a parameter. A test that needs the real environment runs in its own process (a `tests/`
  binary, or nextest's process-per-test).

## proptest: setup

`Cargo.toml`:

```toml
[dev-dependencies]
proptest = "1"
proptest-derive = "0.5"   # enables #[derive(Arbitrary)]
```

An optional `proptest.toml` at the project root with reasonable defaults:

```toml
# random inputs tried per property
cases = 256
verbose = 0

# rejection limits
max_global_rejects = 1024
max_local_rejects = 65536

# shrinking budget (time in milliseconds)
max_shrink_iters = 1024
max_shrink_time = 60_000

failure_persistence = { source_file = "proptest-regressions/", file_name = "regressions.txt" }
```

`failure_persistence` is what makes proptest worth it. Each failing input is written to
`proptest-regressions/<test_name>.txt`, and the next run replays those inputs before anything
else, so a fixed bug stays fixed. Commit that directory; when a new failure appears in the git
diff, check it in.

## A first property

```rust
use proptest::prelude::*;

proptest! {
    #[test]
    fn amount_survives_encode_decode(cents in any::<i64>(), currency in 0u8..=3) {
        let original = Amount { cents, currency };
        // encode must always produce something decode accepts
        let back = decode_amount(&encode_amount(&original)).expect("encoded amount must decode");
        prop_assert_eq!(back, original);
    }
}
```

Each argument is `name in strategy`. The body runs on many random samples; a failing one is shrunk
to the smallest input that still fails.

## Strategies

| Strategy | Generates |
|---|---|
| `any::<T>()` | any `T` that implements `Arbitrary` |
| `0u32..100` | integers in a range |
| `prop::sample::select(slice)` | one element of a list |
| `prop::collection::vec(elem, range)` | a `Vec` whose length is in the range |
| `prop::collection::hash_map(k, v, n..m)` | a `HashMap` |
| `prop::option::of(strategy)` | an `Option` |
| `prop::result::maybe_ok(ok, err)` | a `Result` |
| `(s1, s2).prop_map(\|(a, b)\| ...)` | combined and transformed values |
| `s.prop_filter("reason", \|v\| pred)` | values with some rejected |
| `s.prop_flat_map(\|v\| dependent)` | a second value that depends on the first |
| `prop_oneof![strategy1, strategy2]` | a union of strategies |
| `r"[a-z]{3,10}"` | strings matching a regex |
| `"\\PC*"` | any string of printable, non-control chars |

```rust
fn invoice_strategy() -> impl Strategy<Value = Invoice> {
    let region = prop::sample::select(vec!["eu", "us", "apac"]);
    let line_items = prop::collection::hash_map(r"[a-z_]{1,20}", any::<String>(), 0..5);
    (region, 0u16..=65535, line_items)
        .prop_map(|(region, due_days, items)| Invoice { region: region.into(), due_days, items })
}

proptest! {
    #[test]
    fn invoice_check_rejects_zero_due(inv in invoice_strategy()) {
        // valid exactly when the due period is non-zero
        prop_assert_eq!(check_invoice(&inv).is_ok(), inv.due_days != 0);
    }
}
```

## Standard properties

Write these by rote. As soon as one of them can be checked, reach for proptest.

| Target | Property | Check |
|---|---|---|
| parser | round-trip | `parse(render(x)) == x` for every valid `x` |
| parser | no panic | `parse(arbitrary_string)` always returns a `Result` |
| parser | idempotent | `parse(parse(x).unwrap().render()) == parse(x).unwrap()` |
| parser | whitespace insensitive (if it applies) | `parse(x) == parse(strip_whitespace(x))` |
| serializer | length bound | `render(x).len() <= bound(x)` |
| serializer | charset | `render(x).chars().all(\|c\| ALLOWED.contains(&c))` |
| collection op | identity | `op_identity(x) == x` (sort sorted input, dedupe unique input) |
| collection op | idempotence | `op(op(x)) == op(x)` |
| collection op | commutativity | `op(a, b) == op(b, a)` (set union, ...) |
| collection op | length | `op(a, b).len() == known_relation(a.len(), b.len())` |
| numeric op | monotonicity | `a <= b => f(a) <= f(b)` |
| numeric op | identity element | `f(x, identity) == x` |

## `#[derive(Arbitrary)]`

```rust
use proptest_derive::Arbitrary;

#[derive(Debug, Clone, PartialEq, Arbitrary)]
struct Velocity {
    #[proptest(strategy = "-100.0..=100.0")] dx: f32,
    #[proptest(strategy = "-100.0..=100.0")] dy: f32,
    #[proptest(strategy = "-100.0..=100.0")] dz: f32,
}

proptest! {
    #[test]
    fn combine_order_does_not_matter(p: Velocity, q: Velocity) {
        let diff = (combine(&q, &p) - combine(&p, &q)).abs();
        prop_assert!(diff < 1e-5);
    }
}
```

The derive writes the strategy for you. A `#[proptest(strategy = "...")]` on a field replaces that
field's default.

## State-machine tests

Types with operations (queues, maps, trees) use `proptest-state-machine`: proptest drives random
operation sequences through a simple reference model and the real type, checking invariants after
each step. This is how bugs in lock-free or complex containers are found.

```rust
use proptest_state_machine::{ReferenceStateMachine, StateMachineTest};

#[derive(Debug, Clone)]
enum Step { Enqueue(i32), Dequeue }

struct BacklogModel;
struct BacklogUnderTest;

impl ReferenceStateMachine for BacklogModel {
    type State = VecDeque<i32>;
    type Transition = Step;

    fn init_state() -> BoxedStrategy<Self::State> {
        Just(VecDeque::new()).boxed()
    }
    fn transitions(_: &Self::State) -> BoxedStrategy<Self::Transition> {
        prop_oneof![Just(Step::Dequeue), any::<i32>().prop_map(Step::Enqueue)].boxed()
    }
    fn apply(mut model: Self::State, step: &Self::Transition) -> Self::State {
        match step {
            Step::Dequeue => { model.pop_front(); }
            Step::Enqueue(v) => model.push_back(*v),
        }
        model
    }
}

impl StateMachineTest for BacklogUnderTest {
    type SystemUnderTest = Backlog<i32>;
    type Reference = BacklogModel;

    fn init_test(_: &<Self::Reference as ReferenceStateMachine>::State) -> Self::SystemUnderTest {
        Backlog::new()
    }
    fn apply(mut real: Self::SystemUnderTest, _: &VecDeque<i32>, step: Step) -> Self::SystemUnderTest {
        match step {
            Step::Dequeue => { real.dequeue(); }
            Step::Enqueue(v) => real.enqueue(v),
        }
        real
    }
    fn check_invariants(real: &Self::SystemUnderTest, model: &VecDeque<i32>) {
        assert_eq!(real.len(), model.len()); // plus front, back, iteration order
    }
}

proptest_state_machine::prop_state_machine! {
    #[test]
    fn backlog_agrees_with_vecdeque(sequential 1..50 => BacklogUnderTest);
}
```

## Shrinking

Failures are cut down to a minimal counter-example. Built-in strategies shrink automatically;
`prop_map` shrinks through the strategy it wraps. `prop_filter` over a wide space is rejection
sampling and spoils shrinking: prefer `prop_flat_map` or a strategy that produces the right shape
directly.

## insta: setup

`Cargo.toml`:

```toml
[dev-dependencies]
insta = { version = "1", features = ["yaml", "json", "redactions", "filters"] }

[dependencies.serde_yaml]
optional = true
version = "0.9"
```

The review CLI is `cargo-insta`. If it is missing, tell the user to run `cargo install cargo-insta`;
do not install it globally yourself.

## insta: snapshot macros

```rust
#[test]
fn usage_text_is_stable() {
    insta::assert_snapshot!(usage_text());
}

#[test]
fn receipt_shapes() {
    let receipt = build_receipt(); // a #[derive(Debug, serde::Serialize)] struct
    insta::assert_debug_snapshot!(receipt);
    insta::assert_yaml_snapshot!(receipt);
    insta::assert_json_snapshot!(receipt);
}
```

The first run writes `src/snapshots/<crate>__usage_text_is_stable.snap.new`. Press `a` in
`cargo insta review` to accept; the `.new` suffix is dropped. Later runs diff against the committed
file, and a mismatch fails the test.

| Macro | Use for |
|---|---|
| `assert_snapshot!` | `String` / `Display` output: CLI help, error messages, generated code |
| `assert_debug_snapshot!` | `{:?}` of Rust-internal data |
| `assert_json_snapshot!` | structured data that crosses a process boundary |
| `assert_yaml_snapshot!` | when YAML diffs read more easily |

## insta: redactions and filters

Values that differ on every run (timestamps, UUIDs, paths) get redacted by selector:

```rust
#[test]
fn shipment_redacted() {
    let (tracking_id, dispatched_at) = (uuid::Uuid::now_v7(), jiff::Timestamp::now());
    let shipment = Shipment { carrier: "dhl".into(), tracking_id, dispatched_at };
    insta::assert_json_snapshot!(shipment, {
        ".dispatched_at" => "[timestamp]",
        ".tracking_id" => "[uuid]",
    });
}
```

Regex filters apply to every snapshot taken inside a settings scope:

```rust
#[test]
fn export_log_filtered() {
    let mut scope = insta::Settings::clone_current();
    scope.add_filter(r"\d+\.\d+ms", "[TIMING]");
    scope.add_filter(r"/tmp/[a-z0-9-]+", "[TMP]");
    scope.bind(|| insta::assert_snapshot!(run_export()));
}
```

`Settings::bind` limits the filters to that closure.

## insta: workflow

1. Write and run the test; you get `.snap.new`.
2. `cargo insta review`: interactive diff, accept or reject.
3. Commit what you accepted.
4. Refactor; mismatches show up as diffs.
5. Correct new output: `cargo insta accept` (or a selective `review`). Wrong: fix the code.

CI fails when uncommitted `.snap.new` files remain:

```bash
cargo nextest run
if find . -name "*.snap.new" | grep -q .; then
    echo "unreviewed snapshots present; run 'cargo insta review'"
    exit 1
fi
```

## Inline snapshots

Short values can keep the expected text in the source, after `@`. `cargo insta accept` rewrites
them in place.

```rust
#[test]
fn inline_snapshots() {
    insta::assert_snapshot!(greeting(), @"hello world");
    insta::assert_json_snapshot!(totals(), @r###"
    {
      "status": "ok",
      "count": 3
    }
    "###);
}
```

## Snapshot mistakes

1. **Unstable output:** `HashMap` order changes per run. Use `BTreeMap` or sort first.
2. **Huge snapshots:** 10KB of JSON when 3 fields matter. Narrow to those fields, or re-review
   10KB after every refactor.
3. **Implementation details:** "called 3 times" is a behavior check; write a real assertion.
4. **Skipping review:** a blind `cargo insta accept --all` defeats the purpose. Always review.

## proptest with insta

Technically possible: inside `proptest!`, clone `insta::Settings`, call
`set_snapshot_suffix(format!("{}", input.hash()))`, and snapshot inside `bind`. It rarely fits.
proptest checks properties; insta checks output shape. Snapshotting random inputs undermines both
tools, so do not do it.

## CI steps

```yaml
- name: Tests
  run: cargo nextest run --all-features

- name: Property regressions (replay)
  run: |
    # proptest-regressions/ inputs run before random ones.
    # A failure here means an old, fixed bug is back.
    cargo nextest run --test-threads 1 --all-features
```

## Limits of proptest

Multi-process or multi-network coordination bugs need integration tests plus fault injection.
Concurrency bugs need `loom` (`references/rust/concurrency.md`). Performance regressions need
`criterion`. For any function from a domain of inputs to outputs, proptest finds more bugs than
unit tests. **Write the property first; derive unit tests from it afterwards.**
