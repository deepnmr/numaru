# Strict Cargo Setup

These are the exact settings each new Rust project receives. Copy them in as they are.

## `rust-toolchain.toml`

```toml
[toolchain]
# stable is the default; nightly is added separately for miri
channel = "stable"
profile = "default"
components = ["clippy", "rust-src", "rustfmt"]
```

Miri needs nightly next to it. If the toolchain is missing, give the user these commands:

```bash
rustup toolchain install nightly --component miri,rust-src
```

## `Cargo.toml`: the `[lints]` tables

```toml
[lints.rust]
# denied
non_ascii_idents = "deny"
unsafe_op_in_unsafe_fn = "deny"
unused_must_use = "deny"
# cfg names are declared up front, so cfg(feture = "x") breaks the build instead of being ignored
unexpected_cfgs = { level = "deny", check-cfg = ["cfg(loom)"] }
# warned
elided_lifetimes_in_paths = "warn"
missing_debug_implementations = "warn"
missing_docs = "warn"
single_use_lifetimes = "warn"
trivial_numeric_casts = "warn"
unreachable_pub = "warn"
unused_lifetimes = "warn"

[lints.clippy]
# whole groups at priority -1 so the single lints below override them
all = { level = "deny", priority = -1 }
cargo = { level = "warn", priority = -1 }
nursery = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }

# panics and placeholders: denied
expect_used = "deny"
indexing_slicing = "deny"
panic = "deny"
todo = "deny"
unimplemented = "deny"
unreachable = "deny"
unwrap_used = "deny"

# unsafe and memory: denied
mem_forget = "deny"
multiple_unsafe_ops_per_block = "deny"
undocumented_unsafe_blocks = "deny"

# casts
as_ptr_cast_mut = "deny"
as_underscore = "deny"
fn_to_numeric_cast_any = "deny"
borrow_as_ptr = "warn"
cast_possible_truncation = "warn"
cast_possible_wrap = "warn"
cast_precision_loss = "warn"
cast_sign_loss = "warn"
ptr_as_ptr = "warn"
arithmetic_side_effects = "warn"

# suppression and dropped results
allow_attributes = "deny"                 # only #[expect(lint, reason)] may silence a lint
allow_attributes_without_reason = "deny"
let_underscore_must_use = "deny"          # `let _ = fallible()` throws the error away

# shared state, process exit, debug output
clone_on_ref_ptr = "warn"
mutex_atomic = "warn"
rc_buffer = "warn"
rc_mutex = "warn"
exit = "warn"
dbg_macro = "warn"
print_stderr = "warn"
print_stdout = "warn"
use_debug = "warn"

# restriction lints taken in on purpose
empty_drop = "warn"
empty_enum = "warn"
empty_structs_with_brackets = "warn"
exhaustive_enums = "warn"      # makes you decide on #[non_exhaustive] for public enums
exhaustive_structs = "warn"
mod_module_files = "warn"      # foo.rs, not foo/mod.rs

# the only project-wide relaxations
module_name_repetitions = "allow"
must_use_candidate = "allow"
```

Why `priority = -1`: a group level is weak and any single lint named after it wins. That is how
`unwrap_used` can be denied while `pedantic` stays at warn rather than deny.

Silence a lint only with `#[expect(clippy::lint_name, reason = "...")]`, placed on the smallest
item that needs it. `#[allow]` lingers forever; `#[expect]` breaks the build as soon as the lint no
longer fires, so stale exceptions cannot accumulate. `allow_attributes` and
`allow_attributes_without_reason` enforce both halves of that rule. `missing_errors_doc` and
`missing_panics_doc` (pedantic) remain on: a public fallible API documents its `# Errors`.

## `Cargo.toml`: profiles

```toml
[profile.dev]
codegen-units = 256
debug = true
incremental = true
opt-level = 0
split-debuginfo = "unpacked"

[profile.release]
codegen-units = 1
debug = "line-tables-only"
lto = "fat"
opt-level = 3
panic = "abort"        # smaller and faster; use "unwind" if FFI needs to catch panics
strip = "symbols"

# Profile used for miri. opt-level 1 keeps interpretation tolerable while
# still producing realistic code shapes. Most keys are ignored by miri,
# overflow-checks is not.
[profile.miri]
inherits = "test"
opt-level = 1
overflow-checks = true
```

`-C target-cpu=native` and PGO belong to deployment, not to defaults. A `native` binary crashes on
older CPUs, and PGO only helps with a training workload that represents production. Turn on either
one only with a measurement before and after.

## `Cargo.toml`: workspace

```toml
[workspace]
resolver = "3"

[workspace.package]
edition = "2024"
license = "Apache-2.0 OR MIT"
rust-version = "1.85"   # minimum for edition 2024; bump only when you need a newer feature

[workspace.dependencies]
# each dependency has a single version here; members write `serde = { workspace = true }`

[workspace.lints]
# each member crate then opts in with:
# [lints]
# workspace = true
```

## Features and build scripts

- **Features only add.** Turning a feature on never removes an API or alters what another feature
  does, and `--all-features` must always compile. Optional dependencies are declared with `dep:`
  (`serde = ["dep:serde"]`) so no implicit feature escapes. Backends that truly exclude each other
  fail loudly:
  `#[cfg(all(feature = "a", feature = "b"))] compile_error!("features `a` and `b` are mutually exclusive");`.
- **`build.rs` is deterministic.** Every input is declared with `cargo::rerun-if-changed=` or
  `cargo::rerun-if-env-changed=`. Output goes only under `OUT_DIR`. No network access, ever. A
  build script that reads undeclared inputs gives stale builds: green locally, red in CI.

## `rustfmt.toml`

```toml
edition = "2024"
max_width = 100
newline_style = "Unix"
unstable_features = false
# imports and modules
group_imports = "StdExternalCrate"
imports_granularity = "Module"
reorder_imports = true
reorder_modules = true
# shorthands
use_field_init_shorthand = true
use_try_shorthand = true
```

Nearly all options are stable rustfmt. `imports_granularity` and `group_imports` exist only on
nightly; stable skips them without error, and CI runs `cargo +nightly fmt --check` to enforce the
import grouping.

## `clippy.toml`

```toml
# must match rust-version so clippy never proposes newer features
msrv = "1.85"

# complexity limits kept low on purpose
cognitive-complexity-threshold = 25
too-many-arguments-threshold = 3   # more than 3 parameters is a smell (see references/code-smells.md)
too-many-lines-threshold = 100
type-complexity-threshold = 250

# up to 4 one-letter bindings may be in scope
single-char-binding-names-threshold = 4

# tests may unwrap, expect, panic, dbg and print
allow-dbg-in-tests = true
allow-expect-in-tests = true
allow-panic-in-tests = true
allow-print-in-tests = true
allow-unwrap-in-tests = true
```

## `deny.toml` (cargo-deny)

```toml
[advisories]
db-urls = ["https://github.com/rustsec/advisory-db"]
db-path = "~/.cargo/advisory-db"
ignore = []
yanked = "deny"

[bans]
highlight = "all"
multiple-versions = "warn"
wildcards = "deny"
# keep superseded crates out of the tree
deny = [
    { name = "actix-web", reason = "use axum" },
    { name = "async-std", reason = "use tokio" },
    { name = "chrono", reason = "use jiff" },
]

[licenses]
confidence-threshold = 0.93
exceptions = []
allow = [
    "Apache-2.0",
    "Apache-2.0 WITH LLVM-exception",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "CC0-1.0",
    "ISC",
    "MIT",
    "MPL-2.0",
    "Unicode-3.0",
    "Unicode-DFS-2016",
    "Zlib",
]

[sources]
allow-registry = ["https://github.com/rust-lang/crates.io-index"]
unknown-git = "warn"
unknown-registry = "deny"
```

## CI workflow (`.github/workflows/ci.yml`)

Nine jobs: fmt, clippy, test (nextest plus doctests, since nextest skips doctests), doc (broken
intra-doc links fail), msrv, miri (two passes: Stacked Borrows, then Tree Borrows), machete, deny
and audit.

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]

env:
  RUST_BACKTRACE: 1
  CARGO_TERM_COLOR: always

jobs:
  clippy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: stable with clippy
        uses: dtolnay/rust-toolchain@stable
        with:
          components: clippy
      - uses: Swatinem/rust-cache@v2
      - run: cargo clippy --workspace --all-features --all-targets -- -D warnings

  fmt:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: nightly rustfmt (import grouping)
        uses: dtolnay/rust-toolchain@nightly
        with:
          components: rustfmt
      - run: cargo +nightly fmt --all -- --check

  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
      - uses: Swatinem/rust-cache@v2
      - name: install nextest
        uses: taiki-e/install-action@nextest
      - run: cargo nextest run --workspace --all-features --all-targets
      - name: doctests (nextest skips them)
        run: cargo test --doc --all-features --workspace

  miri:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: nightly with miri
        uses: dtolnay/rust-toolchain@nightly
        with:
          components: miri, rust-src
      - uses: Swatinem/rust-cache@v2
      - uses: taiki-e/install-action@nextest
      - name: miri, stacked borrows
        env:
          MIRIFLAGS: "-Zmiri-strict-provenance -Zmiri-symbolic-alignment-check"
        run: cargo +nightly miri nextest run --workspace --all-features
      - name: miri, tree borrows
        env:
          MIRIFLAGS: "-Zmiri-tree-borrows -Zmiri-strict-provenance -Zmiri-symbolic-alignment-check"
        run: cargo +nightly miri nextest run --workspace --all-features

  doc:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
      - uses: Swatinem/rust-cache@v2
      - name: rustdoc, warnings are errors
        env:
          RUSTDOCFLAGS: "-D warnings"
        run: cargo doc --no-deps --all-features --workspace

  msrv:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: toolchain equal to rust-version
        uses: dtolnay/rust-toolchain@1.85
      - uses: Swatinem/rust-cache@v2
      - run: cargo check --all-features --workspace

  deny:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: licenses, bans, advisories, sources
        uses: EmbarkStudios/cargo-deny-action@v2
        with:
          command: check all

  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: rustsec advisories
        uses: rustsec/audit-check@v1
        with:
          token: ${{ secrets.GITHUB_TOKEN }}

  machete:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: dtolnay/rust-toolchain@stable
      - uses: bnjbvr/cargo-machete@main
```

## Bootstrapping a project

`node <skill>/scripts/new-project.mjs rust <name>` scaffolds a project with these settings. By
hand, the steps are:

```bash
cargo new --bin my-app --edition 2024
cd my-app
# then add every config file from this page
```

The cargo subcommands and the miri toolchain are global installs. Do not run them yourself; if one
is missing, give the user this list:

```bash
cargo install cargo-deny cargo-edit cargo-machete cargo-nextest cargo-watch
rustup toolchain install nightly --component miri
```

The user then commits the bootstrap, for example as `chore: bootstrap strict toolchain`.

Gate after each change:

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
cargo nextest run
cargo test --doc
cargo +nightly miri nextest run   # required once the change involves unsafe
```

Every step must pass before the next one runs.
