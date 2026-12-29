# Stack: iron list, canonical libraries, toolchain, upgrades

These tables hold for every language the skill covers. A per-language reference may tighten a rule; it never loosens one.

## Iron list across languages

| Iron rule | Python | Rust | TypeScript | Go |
|---|---|---|---|---|
| Immutable unless stated | Pydantic `frozen=True` or `@dataclass(frozen=True, slots=True)` | plain `let` everywhere; `let mut` only where mutating is the stated job | `readonly` on all fields, `readonly T[]` for arrays | value types with unexported fields; mutation methods only where mutating is the job |
| Branded primitives | `OrderId = NewType("OrderId", int)` | newtype tuple, e.g. `struct OrderId(u64);` | `type OrderId = Brand<string, "OrderId">` | `type OrderID string` plus a smart constructor over an unexported field |
| Exhaustive matching on variants | `match` with `assert_never` | `match`; the compiler checks it | `switch` with `assertNever` | sealed interface, type switch, and the **`exhaustive` linter**, because the compiler gives no help |
| No untyped escape hatches | public signatures carry no `Any`; no `cast`; no `# type: ignore` | no `unwrap`/`expect` outside tests (an invariant `expect` is allowed only under `#[expect(clippy::expect_used, reason)]`); no numeric `as`; no `#[allow]`, silence lints with `#[expect(lint, reason)]` | no `any`; no `as` except `as const` and `satisfies`; no `!`; no `@ts-ignore`; no `@ts-expect-error` | domain signatures carry no `interface{}` or bare `any`; never `_ = err`; every `//nolint` states a reason |
| Errors are never bare strings | a typed exception dataclass that defines `__str__` | a `thiserror` enum in libraries, `anyhow` plus `.context(...)` in apps | an `Error` subclass with typed fields | sentinels from `errors.New` and typed `*XError` structs; wrap with `%w`; test with `errors.Is/As` |
| Catch only at the boundary | catch the precise exception you expect; a broad `except Exception` lives only in `main()` and logs, then re-raises | propagate with `?`; library code never calls `panic!` | each `catch` narrows via `instanceof`, then re-throws or converts; empty catch blocks are banned | check every `(T, error)`; `panic` only in `main` and tests; handlers report through a single `httperr.Write` funnel |
| Resources are scoped | `with`, or `async with` in async code | a `Drop` impl or a RAII guard | `using` / `await using` (TC39 explicit resource management) | `defer x.Close()` right after acquiring; the `bodyclose` and `sqlclosecheck` linters enforce it |
| A real async runtime | `anyio`, never bare `asyncio` | `tokio` (`async-std` is no longer maintained) | the platform's own async (Bun or Node), cancelled in a structured way through `AbortSignal` | `context.Context` as first parameter, `errgroup` for structured concurrency, `-race` on every test run |
| Modern HTTP client | [`httpx2`](https://github.com/pydantic/httpx2) with HTTP/2, brotli and zstd | `reqwest` on rustls | `ky` by default, `undici` direct API where Node performance matters; bare `fetch` never ships to prod | stdlib `net/http.Client` with a tuned `Transport`, plus `go-retryablehttp` for retries and backoff |
| Parameters are not mutated | treat parameters as inputs and return a new value | `&mut` only where mutating is the stated job | never reassign a parameter (`noParameterAssign`) | value receivers unless the method really mutates, pointer receivers only then; `copylocks` in vet enforces it |
| No helper for a single use | keep a 3-line operation inline; abstract only when a second caller appears | same rule | same rule | same rule |

## Canonical libraries (2026)

Take these unless the project manifest already chose something else.

| Area | Python | Rust | TypeScript | Go |
|---|---|---|---|---|
| Parsing input at the boundary | **Pydantic v2** | **serde** with `#[derive(Deserialize)]`, plus `validator` | **Zod v4** (Standard Schema) | `validator/v10` for HTTP, `protovalidate` for proto, smart constructors for the domain |
| Internal value objects | `@dataclass(frozen=True, slots=True)` | a plain `struct` or a newtype tuple struct | a `type` alias with `readonly` fields | a struct with unexported fields and a `NewX(...)` constructor |
| Error types | typed exception dataclass | `thiserror` for libraries, `anyhow` for apps | `Error` subclass plus the Result pattern | `errors.New` sentinels, typed `*XError` structs, `%w` wrapping |
| HTTP client | [`httpx2`](https://github.com/pydantic/httpx2) | `reqwest` | `ky` / `undici` | stdlib `net/http` + `go-retryablehttp` |
| Web framework | **FastAPI** | **axum** | **Hono** with `hono-openapi` | **gin** (the de facto choice, about 48%), `chi` when minimal, `connect-go` for RPC |
| Database / ORM | SQLAlchemy 2.x async on `asyncpg` | `sqlx`, checked at compile time | **Drizzle** | **sqlc** generating from `.sql`, with `pgx/v5` and `goose` migrations |
| CLI | **typer** + `rich` | **clap** derive + `color-eyre` + `indicatif` | `commander` + `@clack/prompts` | **cobra** + `huh` for prompts + `slog` |
| Logging and observability | `structlog` in prod, `rich.logging` in dev | **tracing** + `tracing-subscriber` | `pino`, structured JSON | stdlib **`log/slog`**; new code never picks logrus, zap or zerolog |
| Tests | `pytest` | `cargo nextest` + `proptest` + `insta` | `bun test` or `vitest` | stdlib `testing` + `testify/require` + `goleak` + `autogold` + `rapid` + `testcontainers` |
| Data and analytics | **polars** + **duckdb** + `numpy`; pandas is banned | `polars-rs` or `arrow` | leave it to a backend service | `arrow-go`, the DuckDB-Go bindings, `gonum` |
| LLM and agents | **pydantic-ai** | shell out to Python in a subprocess | **Vercel AI SDK** | plain `net/http` + Connect; langchaingo is not recommended |
| TUI | **textual** | `ratatui` | `@clack/prompts` or ink | **bubbletea v2 RC** with `bubbles/v2` and `lipgloss/v2`; v2 is required for CJK IME |
| Config from the environment | **pydantic-settings** | `figment` or `config` | `zod` over `process.env` | `caarlos0/env/v11` (env via struct tags) |

**Bare constructors are bugs.** Building any of these clients with the default constructor and nothing else (no timeouts, no pool tuning, no schema) is a defect. The per-language references give the production defaults.

## Toolchain

This is the only setup that counts as acceptable.

| Category | Python | Rust | TypeScript | Go |
|---|---|---|---|---|
| Packages and projects | **uv**; never pip, poetry or conda | **cargo** with `cargo-nextest`, `cargo-machete`, `cargo-deny` | **Bun** as runtime and package manager; pnpm only when Node is forced | **`go modules`**, with `go work` in monorepos |
| Type checking | **basedpyright**, `typeCheckingMode = "all"` | rustc with `-D warnings`, clippy groups `pedantic`, `nursery` and `cargo` | `tsc --noEmit` (`tsgo` once available) with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax` | the Go compiler, **`golangci-lint v2`** with the strict bundle, and **`nilaway`** for nil-dereference analysis |
| Lint and format | **ruff**, `select = ["ALL"]` | `clippy` and `rustfmt` | **oxlint** (type-aware with **oxlint-tsgolint**) and **oxfmt**; Biome stays where a repository already has it | **`gofumpt`** (a stricter gofmt), `goimports -local`, `golangci-lint v2` |
| Test runner | **pytest** | **cargo-nextest** | `bun test` / `vitest` | stdlib `go test -race -shuffle=on -count=1` with `goleak` |
| UB and soundness gate | none | **nightly miri**, strict provenance, plus a Tree Borrows pass | none | **`nilaway`**, the `-race` detector and `goleak` together play this role |
| Throwaway scripts | **PEP 723** inline metadata, run with `uv run script.py` | **rust-script** with an inline `Cargo.toml` block | `bun run script.ts` | `//go:build ignore`, run with `go run script.go` |
| New project scaffold | `node scripts/new-project.mjs python <name>` | `node scripts/new-project.mjs rust <name>` | `node scripts/new-project.mjs typescript <name>` | `node scripts/new-project.mjs go <name>` |
| Pre-commit and CI gate | see the gate commands below | see below | see below | see below |

### Gate commands

Run the whole chain before every commit and in CI. Each step must pass before the next runs.

```bash
# Python
ruff format --check . && ruff check . && basedpyright && pytest

# Rust
cargo clippy --all-targets -- -D warnings \
  && cargo nextest run \
  && cargo test --doc \
  && cargo +nightly miri nextest run

# TypeScript
bunx oxlint --type-aware --deny-warnings \
  && bunx oxfmt --check \
  && bunx tsc --noEmit \
  && bun test

# Go
gofumpt -l . \
  && golangci-lint run ./... \
  && nilaway ./... \
  && go test -race -shuffle=on -count=1 ./...
```

The scaffold script is `scripts/new-project.mjs` inside this skill folder; run it with the language as the first argument.

**`"strict": true` is not strict by itself.** A `tsconfig.json` that sets only that flag misses the extra flags listed in `references/typescript/tsconfig-strict.md`. The same holds for `pyproject.toml` (`references/python/pyproject-strict.md`) and `Cargo.toml` (`references/rust/cargo-strict.md`): the references carry the full canonical config.

## Dependency upgrades

- **Below 1.0, a minor bump is a major bump.** Semver guarantees nothing before 1.0. Treat `0.N` to `0.N+1` as breaking: read the changelog, build, and run the whole suite before you trust it. A new required field in a public options type is a typical `0.x` "minor" release.
- **Versions hide outside the manifest.** Before you commit a bump, search the repository for the old version string. Dockerfiles that pin a global CLI, CI workflows and docs all keep their own copies. Bumping only the package manifest ships a deploy where parts disagree.
- **Lockfiles are never merged by hand.** On a conflict, take one side completely and let the package manager regenerate the file. The resolver owns it, not you.
