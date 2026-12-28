# CLI stack: clap, color-eyre, tracing, indicatif, dialoguer

Default for any new CLI: typed arguments, readable errors, progress, prompts when needed.

## Cargo.toml

```toml
[package]
edition = "2024"
name = "shipctl"
version = "0.1.0"

[dependencies]
anyhow = "1"
clap = { version = "4", features = ["derive", "env", "wrap_help", "color", "unicode"] }
clap_complete = "4"
color-eyre = "0.6"
console = "0.15"
dialoguer = { version = "0.11", features = ["fuzzy-select"] }
indicatif = { version = "0.17", features = ["tokio"] }
tokio = { version = "1", features = ["macros", "rt-multi-thread", "fs", "process", "signal"] }
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter", "fmt"] }

[profile.release]
codegen-units = 1
lto = "fat"
opt-level = 3
panic = "abort"
strip = "symbols"
```

## Arguments

```rust
// src/cli.rs
use clap::{Parser, Subcommand, ValueEnum};

#[derive(Debug, Parser)]
#[command(name = "shipctl", version, author, arg_required_else_help = true,
    about = "Manage shipments from the terminal",
    long_about = "Longer text for --help")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
    /// Config file
    #[arg(short, long, global = true, env = "SHIPCTL_CONFIG", default_value = "config.toml")]
    pub config: std::path::PathBuf,
    /// -v info, -vv debug, -vvv trace
    #[arg(short, long, global = true, action = clap::ArgAction::Count)]
    pub verbose: u8,
    /// Errors only
    #[arg(short, long, global = true, conflicts_with = "verbose")]
    pub quiet: bool,
    /// Color even when piped
    #[arg(long, global = true, value_enum, default_value_t = ColorChoice::Auto)]
    pub color: ColorChoice,
    /// Output format
    #[arg(short, long, global = true, value_enum, default_value_t = OutputFormat::Pretty)]
    pub format: OutputFormat,
}

#[derive(Debug, Clone, ValueEnum)] pub enum OutputFormat { Pretty, Json, Plain }
#[derive(Debug, Clone, ValueEnum)] pub enum ColorChoice { Auto, Always, Never }
#[derive(Debug, Clone, ValueEnum)] pub enum Quality { Draft, Print }

#[derive(Debug, Subcommand)]
pub enum Command {
    Label(LabelArgs),
    Track(TrackArgs),
    /// Shell completions
    Completions { #[arg(value_enum)] shell: clap_complete::Shell },
}

#[derive(Debug, clap::Args)]
pub struct LabelArgs {
    #[arg(short, long, default_value = "labels")]
    pub out_dir: std::path::PathBuf,
    #[arg(short, long, value_enum, default_value_t = Quality::Print)]
    pub quality: Quality,
    /// Manifests to process (all when empty)
    pub manifests: Vec<std::path::PathBuf>,
}

#[derive(Debug, clap::Args)]
pub struct TrackArgs {
    #[arg(short, long, default_value = "**/*.rs")]
    pub pattern: String,
}
```

Derive keys: `env = "VAR"` falls back to the env var; `global = true` passes the flag to every
subcommand; `arg_required_else_help = true` prints help on a bare call; `value_enum` gives
case-insensitive parsing and completion; `action = clap::ArgAction::Count` makes `-vv` equal 2;
`conflicts_with` marks incompatible flags.

## main and logging

```rust
// src/main.rs
fn main() -> color_eyre::Result<()> {
    color_eyre::install()?;
    let cli = Cli::parse();
    init_tracing(&cli);
    match cli.color {
        ColorChoice::Always => console::set_colors_enabled(true),
        ColorChoice::Never => console::set_colors_enabled(false),
        ColorChoice::Auto => {}
    }
    match cli.command {
        Command::Completions { shell } => {
            let mut cmd = <Cli as clap::CommandFactory>::command();
            clap_complete::generate(shell, &mut cmd, "shipctl", &mut std::io::stdout());
            Ok(())
        }
        Command::Label(args) => shipctl::commands::label::run(&cli, args),
        Command::Track(args) => shipctl::commands::track::run(&cli, args),
    }
}

fn init_tracing(cli: &Cli) {
    use tracing::Level;
    let level = match (cli.quiet, cli.verbose) {
        (true, _) => Level::ERROR,
        (false, 0) => Level::WARN,
        (false, 1) => Level::INFO,
        (false, 2) => Level::DEBUG,
        (false, _) => Level::TRACE,
    };
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(format!("shipctl={level}")));
    tracing_subscriber::fmt()
        .compact().without_time().with_target(false)
        .with_writer(std::io::stderr)
        .with_env_filter(filter)
        .init();
}
```

**Logs and progress go to stderr**; stdout is the tool's output, which users pipe. **Verbosity comes
from `-v`**; `RUST_LOG` remains a secondary escape hatch for developers.

## Progress: indicatif

```rust
use indicatif::{MultiProgress, ProgressBar, ProgressStyle};

let multi = MultiProgress::new();
let bar = multi.add(ProgressBar::new(manifests.len() as u64));
bar.set_style(ProgressStyle::with_template(
    "{spinner:.green} [{elapsed_precise}] [{wide_bar:.cyan/blue}] {pos}/{len} ({eta}) {msg}",
)?.progress_chars("=>-"));
for m in &manifests {
    bar.set_message(m.display().to_string());
    print_labels(m)?;
    bar.inc(1);
}
bar.finish_with_message("done");

// Unknown total: a spinner.
let waiting = ProgressBar::new_spinner();
waiting.set_message("contacting carrier…");
waiting.enable_steady_tick(Duration::from_millis(80));
let session = carrier_login().await?;
waiting.finish_and_clear();

// One bar per parallel worker.
let bars: Vec<_> = (0..workers).map(|n| {
    let b = multi.add(ProgressBar::new(batch_size)).with_prefix(n.to_string());
    b.set_style(ProgressStyle::with_template("worker {prefix}: {pos}/{len}")?);
    b
}).collect();
```

`MultiProgress` keeps bars stacked and redraws cleanly under concurrent updates. Off a terminal,
indicatif quietly stops animating; force it with
`bar.set_draw_target(ProgressDrawTarget::stdout())` or `hidden()`.

## Prompts: dialoguer

```rust
use dialoguer::{theme::ColorfulTheme, Confirm, FuzzySelect, Input, MultiSelect, Password, Select};
let theme = ColorfulTheme::default();

let warehouse: String = Input::with_theme(&theme)
    .with_prompt("Warehouse code")
    .validate_with(|t: &String| -> Result<(), &str> {
        let ok = t.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_');
        if ok { Ok(()) } else { Err("letters, digits, '-' or '_' only") }
    })
    .interact_text()?;

let token = Password::with_theme(&theme).with_prompt("API token")
    .with_confirmation("Again", "entries differ").interact()?;

let proceed: bool = Confirm::with_theme(&theme).default(false)
    .with_prompt(format!("Void all labels in {}? No undo.", out_dir.display())).interact()?;
if !proceed { return Ok(()); }

let carrier = Select::with_theme(&theme)
    .with_prompt("Carrier").items(&["ups", "dhl", "fedex"]).default(0).interact()?;
let extras = MultiSelect::with_theme(&theme).with_prompt("Add-ons")
    .items(&["insurance", "signature", "saturday"]).defaults(&[true, false, false]).interact()?;
```

Check for a terminal first:
`if !console::user_attended() { anyhow::bail!("input needed but stdin is not a terminal"); }`.
For tests and automation, offer `--non-interactive` and gate every prompt behind it.

## Output

```rust
use std::io::Write as _;
// println! panics on a closed stdout (`shipctl ... | head -1`); a locked
// handle returns the error, so a broken pipe exits cleanly.
let mut out = std::io::stdout().lock();
match cli.format {
    OutputFormat::Json => { serde_json::to_writer(&mut out, &report)?; writeln!(out)?; }
    OutputFormat::Plain => for r in &report.rows {
        writeln!(out, "{}\t{}\t{}", r.tracking_no, r.carrier, r.status)?;
    },
    OutputFormat::Pretty => {
        use console::style;
        let term = console::Term::stdout();
        for r in &report.rows {
            term.write_line(&format!("{} {} {}", style(&r.tracking_no).green(),
                style(&r.carrier).yellow(), style(&r.status).dim()))?;
        }
    }
}
```

Always provide `--format json` for `jq`, scripts and other tools.

## Shell completions

Generated by `Completions`; install them from your install script:

```bash
shipctl completions zsh  > "${fpath[1]}/_shipctl"
shipctl completions fish > ~/.config/fish/completions/shipctl.fish
shipctl completions bash > /etc/bash_completion.d/shipctl
```

## Ctrl-C

Async command:

```rust
tokio::select! {
    outcome = sync_all_shipments() => outcome,
    _ = tokio::signal::ctrl_c() => {
        tracing::warn!("interrupted; rolling back");
        rollback().await?;
        std::process::exit(130); // standard SIGINT exit code
    }
}
```

Sync CLI, one-shot handler from the `ctrlc` crate:

```rust
let stop = Arc::new(AtomicBool::new(false));
let flag = Arc::clone(&stop);
ctrlc::set_handler(move || flag.store(true, Ordering::SeqCst))?;
while !stop.load(Ordering::Relaxed) { process_next_batch()?; }
```

## color-eyre reports

```rust
fn main() -> color_eyre::Result<()> {
    color_eyre::config::HookBuilder::default()
        .panic_section("Probably a bug; please file it at https://github.com/me/shipctl/issues")
        .display_location_section(false) // hide file:line
        .display_env_section(false)      // hide SPANTRACE/BACKTRACE hints
        .install()?;
    real_main()
}
```

`.wrap_err("...")` (`eyre::WrapErr`, akin to anyhow's `.context`) yields a numbered chain.
`RUST_BACKTRACE=1` shows the full trace, `RUST_SPANTRACE=1` the spans where it failed.

## Distribution

- `cargo dist init`: prebuilt-binary release pipeline (cross-platform tarballs, installers).
- Through dist: Homebrew tap, AUR, scoop, Chocolatey.
- Enterprise audience: sign Linux binaries with `cosign`.
- Static Linux binary: `--target x86_64-unknown-linux-musl` (or `aarch64-unknown-linux-musl`).
- wasm-runnable CLIs (`wasi-cli`): `--target wasm32-wasip1`.

## Common mistakes

1. **Mixed streams**: output to stdout, logs/progress to stderr.
2. **No `--non-interactive`**: prompts stall automation.
3. **Unconditional color**: honor `NO_COLOR`, detect a TTY with `console::user_attended()`.
4. **Errors via `println!`**: `tracing::error!` hits stderr and obeys verbosity.
5. **`unwrap()` on `Cli::parse()`**: `parse()` already exits with a clean error and help.
6. **Big handlers in `main.rs`**: split into `src/commands/<name>.rs`.
7. **Sloppy exit codes**: `std::process::exit(1)` general error, `2` usage, `130` SIGINT; or return
   `Result` and let `main` map it.

## Testing

```rust
// tests/cli.rs
use assert_cmd::Command;
use predicates::prelude::*;

fn shipctl() -> Command { Command::cargo_bin("shipctl").unwrap() }

#[test]
fn unknown_subcommand_fails() {
    shipctl().arg("teleport").assert().failure().stderr(predicate::str::contains("unrecognized subcommand"));
}

#[test]
fn help_lists_usage() {
    shipctl().arg("--help").assert().success().stdout(predicate::str::contains("Usage:"));
}
```

The binary is compiled once per run; `assert_cmd` then offers fluent assertions on it.
