# Rust

For cargo projects, tokio and panics. Most Rust sessions need no debugger at all: the compiler has already ruled out a whole class of bugs, and `dbg!`, logs and a backtrace answer the rest faster than gdb.

## Before you attach

```bash
cargo --version; rustc --version
cat rust-toolchain.toml rust-toolchain 2>/dev/null
head -30 Cargo.toml; grep -nE '^\[profile' Cargo.toml
grep -nE '^(tokio|async-std|smol|tracing|env_logger|log)\b' Cargo.toml
command -v rust-gdb rust-lldb lldb gdb rr tokio-console cargo-expand
```

`cargo run` and `cargo build` use the `dev` profile, which carries debug information. `--release` leaves it out. Debug in `dev` unless the bug appears only with optimisation (see the release section).

## Lightest tool first

Pick the first one in this list that can decide your hypothesis:

1. `dbg!(expr)`: one value at one place. Prints file, line, the expression and its value, and gives the value back, so it fits inside an expression. It settles most questions.
2. `RUST_LOG` with `tracing` or `env_logger`: the flow and state across an operation, without a code change when the crate already logs.
3. `RUST_BACKTRACE=1` or `full`: for a panic. It almost always suffices; a panic seldom needs a live debugger.
4. `rust-gdb` or `rust-lldb`: when execution must stop and memory must be read, above all in `unsafe` code and FFI.
5. Sanitizers or `rr`: corruption, races and failures that depend on timing.
6. `tokio-console`: async tasks that hang, leak or spin.
7. `cargo expand`: when a macro may produce code other than you think.

## `dbg!`

```rust
let doubled = dbg!(x * 2);                         // [src/main.rs:7:19] x * 2 = 10
let total: u64 = items.iter().filter(|i| i.active).map(|i| dbg!(i.cost)).sum();
dbg!(&user, &request, started.elapsed());          // several values; borrow to keep ownership
```

It writes to stderr, so output on stdout stays clean for pipes. Pass references (`dbg!(&v)`) for values you still need, since `dbg!` moves what it gets. It is compiled into release builds too. Journal every one; cleanup removes them all.

## `RUST_LOG`

| Setting | Effect |
|---|---|
| `RUST_LOG=debug cargo run` | everything at debug and above |
| `RUST_LOG=trace cargo run` | everything; very loud |
| `RUST_LOG=my_crate=trace,hyper=info` | per crate or module |
| `RUST_LOG=debug,tokio=off,h2=off` | quiet the noisy dependencies |

The variable works only if the program installs a subscriber that reads it (`tracing_subscriber::EnvFilter`, `env_logger::init()`). With `tracing`, `#[tracing::instrument]` on a function logs each call with its arguments and duration as a span, without touching the body; add `skip(...)` for arguments that are large or secret.

## Panics and `RUST_BACKTRACE`

`RUST_BACKTRACE=1 cargo run` prints the backtrace of a panic; `RUST_BACKTRACE=full` adds the frames of std and the runtime. The panic message names file and line; the backtrace shows the road there. Together they solve most crashes. A panic inside a spawned thread or task appears only if somebody joins or awaits it; see the hidden failures below.

## rust-gdb and rust-lldb

The wrappers load Rust pretty-printers, so `Vec`, `Option`, `String` and `HashMap` print as values instead of raw structs.

| Goal | Command |
|---|---|
| start | `cargo build && rust-gdb target/debug/app` (or `rust-lldb`) |
| with arguments | `rust-gdb --args target/debug/app --port 8080` |
| attach to a running process | `rust-gdb -p "$(pgrep -n app)"` (may need `ptrace` permission) |
| a test binary | `cargo test --no-run` prints its path; run that path under the debugger with the test name as argument |

At the gdb prompt:

| Command | Does |
|---|---|
| `b main`, `b my_crate::module::function`, `b src/handler.rs:42` | breakpoints; Rust paths work, so mangled names are seldom needed |
| `info functions handler` | find the exact symbol when a path does not match |
| `rbreak ^my_crate::db::` | a breakpoint on every function that matches |
| `p x`, `p *ptr`, `info locals`, `info args` | values, through the pretty-printers |
| `bt`, `frame 3` | backtrace, switch frame |
| `watch my_var` | stop when the value changes |

pwndbg also works on top of rust-gdb and keeps registers, stack and disassembly in view, which helps for `unsafe` and FFI bugs.

## Sanitizers (nightly)

When a crash, race or leak depends too much on timing or state to be explained from a backtrace, let the compiler instrument the program. It then stops at the bad operation itself.

| Suspected | Command | Reports |
|---|---|---|
| out-of-bounds or use-after-free | `RUSTFLAGS='-Zsanitizer=address' cargo +nightly run --target x86_64-unknown-linux-gnu` | the access, where the memory was allocated and freed |
| data race between threads | `RUSTFLAGS='-Zsanitizer=thread' cargo +nightly test -Zbuild-std --target x86_64-unknown-linux-gnu` | both conflicting accesses |
| leak | `RUSTFLAGS='-Zsanitizer=leak' cargo +nightly run --target x86_64-unknown-linux-gnu` | memory still allocated at exit |

The flag goes to rustc, so it is set through `RUSTFLAGS`; naming `--target` keeps build scripts and proc macros uninstrumented. ThreadSanitizer needs std rebuilt (`-Zbuild-std`, with the `rust-src` component). Run the one that matches the suspected class, before attaching a debugger to optimised or timing-sensitive code.

## rr: record once, replay backwards

On Linux x86-64, record the failing run once and replay it as often as needed, exactly the same each time, including running backwards from the failure:

```bash
rr record target/debug/app --flag
rr replay            # a gdb prompt: c, reverse-continue, reverse-step, watch + reverse-continue
```

`watch` on the corrupted value and then `reverse-continue` lands on the write that corrupted it. rr needs hardware performance counters: it does not run on macOS, on Apple Silicon, or in many VMs and containers. Use rust-lldb or a sanitizer there.

## tokio-console

For tokio programs whose tasks hang, leak or spin:

1. Add the `console-subscriber` crate and call `console_subscriber::init();` at the start of `main` (instead of the usual subscriber).
2. Build with `RUSTFLAGS="--cfg tokio_unstable" cargo run`.
3. Start `tokio-console` in another job; it connects to `127.0.0.1:6669`.

It lists every task with its state, how often it was woken and polled, how long each poll took, and which task spawned it. A task that is never woken, or one whose poll never returns, is the hang. Both edits go in the journal.

## cargo expand

`cargo expand` (from the `cargo-expand` crate, installed into the user's cargo bin only with consent) prints the crate after macro expansion; `cargo expand path::to::item` limits it to one item. Use it when `#[derive]`, `#[tokio::main]`, `#[async_trait]` or a crate's own macro may generate something else than you assume.

## Release builds

When the bug shows only with `--release`, keep the optimisation and add symbols:

```toml
[profile.release]
debug = true
```

Then `rust-gdb target/release/app` has names and lines. Expect values reported as optimised out and lines that jump; this is the setting for bugs in inlining and code generation. Journal the change to Cargo.toml.

## Where Rust hides errors

| Pattern | What disappears |
|---|---|
| `.unwrap_or_default()`, `.unwrap_or(fallback)` | the error, replaced by a value that looks valid |
| `let _ = fallible();` | the `Result`, discarded without a warning |
| `if let Ok(v) = r { … }` without `else` | the `Err` case |
| `.ok()` in a chain | the error, turned into `None` |
| a panicking task spawned and never awaited | the panic stays inside the `JoinHandle`; quiet when logs are off |
| `eprintln!` with stderr sent to `/dev/null` | the message |
| a `Drop` that panics while already unwinding | the process aborts without the first message reaching a log |

## Cleanup

```bash
git diff | grep -nE 'dbg!\(|console_subscriber|tokio_unstable'   # nothing that is not part of the fix
git diff Cargo.toml                                              # debug = true and console-subscriber are gone
unset RUST_LOG RUST_BACKTRACE RUSTFLAGS
pkill -f 'rust-(gdb|lldb)' || true
ss -ltnp 2>/dev/null | grep ':6669'                              # tokio-console port must be free
```

Remove `rr` traces you recorded (`~/.local/share/rr/`) when the journal lists them, and stop your `bg_run` jobs.
