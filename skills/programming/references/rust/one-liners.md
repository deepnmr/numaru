# Rust one-liners and throwaway scripts

Throwaway ergonomics, production hygiene. Scripts keep the strict lints, the type discipline and
the miri rule for any `unsafe`. Only the dependency declaration moves into the file.

## `rust-script` (the default)

If `rust-script` is missing, tell the user to run `cargo install rust-script`; do not install it
globally yourself.

```rust
#!/usr/bin/env rust-script
//! Print the byte size of a web page. Usage: ./pagesize.rs <url>
//!
//! ```cargo
//! [dependencies]
//! anyhow = "1"
//! reqwest = { version = "0.12", features = ["blocking"] }
//! ```

use anyhow::Context as _;

fn main() -> anyhow::Result<()> {
    let target = std::env::args().nth(1).context("usage: pagesize.rs <url>")?;
    let page = reqwest::blocking::get(&target)?.error_for_status()?.text()?;
    println!("{} bytes", page.len());
    Ok(())
}
```

`chmod +x pagesize.rs`, then `./pagesize.rs https://example.com`. The `cargo` fence inside the `//!`
comment is an inline `Cargo.toml`; the rest is plain Rust.

## Async script

```rust
#!/usr/bin/env rust-script
//! ```cargo
//! [dependencies]
//! anyhow = "1"
//! reqwest = "0.12"
//! tokio = { version = "1", features = ["full"] }
//! ```

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let http = reqwest::Client::new();
    let mirrors = ["https://example.org", "https://example.com"];
    let fetches = mirrors.iter().map(|site| {
        let http = http.clone();
        async move { http.get(*site).send().await?.text().await }
    });
    let pages = futures::future::join_all(fetches).await;
    for (site, page) in mirrors.iter().zip(pages) {
        match page {
            Err(err) => eprintln!("{site}: error {err}"),
            Ok(text) => println!("{site}: {} bytes", text.len()),
        }
    }
    Ok(())
}
```

## Script with a CLI

```rust
#!/usr/bin/env rust-script
//! ```cargo
//! [dependencies]
//! anyhow = "1"
//! clap = { version = "4", features = ["derive"] }
//! ```

use clap::Parser;

#[derive(Parser, Debug)]
#[command(version, about = "number matching files into a new naming scheme")]
struct Args {
    /// Glob selecting the files
    glob: String,
    /// New name; {n} becomes the running index
    scheme: String,
    /// Print the plan only
    #[arg(long)]
    dry_run: bool,
}

fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let found: Vec<_> = glob::glob(&args.glob)?.collect::<Result<_, _>>()?;
    for (index, path) in found.iter().enumerate() {
        let renamed = args.scheme.replace("{n}", &index.to_string());
        if args.dry_run {
            println!("{} -> {renamed}", path.display());
        } else {
            std::fs::rename(path, &renamed)?;
        }
    }
    Ok(())
}
```

## Build cache

Binaries are cached in `~/.cache/rust-script/`: the first run compiles fully and is slow, later
runs are instant. `rust-script --clear-cache` empties it. For portability, build into the script's
own directory (this leaves a `target/` with the prebuilt binary beside it):

```bash
rust-script --build-only --base-path . ./script.rs
```

## `cargo script` (RFC 3424, nightly only)

Cargo's built-in successor, with front-matter syntax:

```rust
#!/usr/bin/env -S cargo +nightly -Zscript
---
package:
  edition = "2024"
  name = "pagesize"

dependencies:
  anyhow = "1"
  reqwest = { version = "0.12", features = ["blocking"] }
---

use anyhow::Context as _;

fn main() -> anyhow::Result<()> {
    let target = std::env::args().nth(1).context("a url is required")?;
    let size = reqwest::blocking::get(&target)?.text()?.len();
    println!("{size}");
    Ok(())
}
```

Stable cargo 1.97 still rejects `-Zscript` and will not run a `.rs` file directly. Use
`rust-script` today. Switch once `cargo script` is stable on every toolchain your scripts run on.

## Strict lints in a script

Add lint tables to the inline manifest:

```rust
//! ```cargo
//! [dependencies]
//! anyhow = "1"
//!
//! [lints.clippy]
//! all = "deny"
//! expect_used = "deny"
//! panic = "deny"
//! pedantic = "warn"
//! unwrap_used = "deny"
//!
//! [lints.rust]
//! unsafe_code = "forbid"
//! ```
```

Now the script is as strict as the project. A prototype that needs a quick `unwrap()` lowers that
lint to `warn` in that one script; never a blanket `allow`. Run with warnings as errors:

```bash
RUSTFLAGS="-D warnings" rust-script ./script.rs
```

## Tests inside a script

```rust
#!/usr/bin/env rust-script
//! ```cargo
//! [dependencies]
//! ```

fn triple(n: i32) -> i32 { n * 3 }

fn main() { println!("{}", triple(14)); }

#[cfg(test)]
mod tests {
    #[test]
    fn triples() { assert_eq!(super::triple(4), 12); }
}
```

Run them with `rust-script --test ./script.rs`.

## When a script is the wrong shape

Make it a real crate (`cargo new --bin`) when it will live longer than a week, needs a `build.rs`,
must ship as a binary to other machines (`cargo dist`), or needs tests (`#[test]` does run in
scripts under `cargo test`, but the workflow is clumsy).

Migration path: begin as a script. Past roughly 200 lines, or when a second `.rs` file is
tempting, `rust-script --emit ./script.rs` dumps a regular Cargo project skeleton to continue in.

## Rust in place of awk

Ad-hoc stdin processing; this keeps JSON log lines with `level == "error"`:

```rust
#!/usr/bin/env rust-script
//! ```cargo
//! [dependencies]
//! serde_json = "1"
//! ```

use std::io::{self, BufRead, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut sink = io::stdout().lock();
    for record in io::stdin().lock().lines() {
        let record = record?;
        let parsed: serde_json::Value = serde_json::from_str(&record)?;
        let is_error = parsed.get("level").and_then(|l| l.as_str()) == Some("error");
        if is_error {
            writeln!(sink, "{record}")?;
        }
    }
    Ok(())
}
```

`cat logs.jsonl | ./only-errors.rs`: typed, and faster than `jq` on big files. Summing a column:

```rust
#!/usr/bin/env rust-script
//! add up the numbers on stdin, one per line
use std::io::{self, BufRead};
fn main() {
    let sum: f64 = io::stdin()
        .lock()
        .lines()
        .filter_map(Result::ok)
        .filter_map(|row| row.trim().parse::<f64>().ok())
        .sum();
    println!("{sum}");
}
```

## Shebang on macOS

macOS needs `env -S` for a shebang with several arguments:

```rust
#!/usr/bin/env -S rust-script --
```

With `--`, the user's arguments reach the script's own parser (clap-style), not rust-script.

## Editors

`rust-analyzer` (VS Code, Helix, Vim) treats the script as `src/main.rs` of an inferred crate, and
most editors detect the inline manifest. If not, keep a temporary `Cargo.toml` with the same
dependencies beside the script while editing, then delete it.

## Lighter than a script

For one throwaway expression, use a REPL: `evcxr_jupyter` (Jupyter kernel) or `irust` (terminal;
if missing, tell the user `cargo install irust`, then run `irust`). REPLs are interactive and not
scriptable; shell pipelines stay on `rust-script`.

## The rule

Same strict lints. Same `clippy::pedantic`. Same rule that every `unsafe` carries a SAFETY
comment. A 30-line script gets no exemption: **when the toolchain enforces production hygiene, it
costs almost nothing.**
