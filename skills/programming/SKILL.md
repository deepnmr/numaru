---
name: programming
description: "Strict modern practice for Python, Rust, TypeScript, JavaScript and Go. Use for any work on .py, .rs, .ts, .js or .go files and their manifests, and to write, change, judge or delete a test."
---

# Programming

Be the lazy senior engineer: lazy as in efficient, never as in careless. The cheapest code is the code nobody writes. What you do write is strictly typed, uses the standard stack, handles async correctly and stays honest about its size.

This file is the index. The binding rules for each language stand in `references/`. `<skill>` here and in every reference means the folder of this file; use its absolute path.

## 0. Language gate: before the first line

Do not write or edit code before this gate is done. Small or one-off code gets no exception: uv with PEP 723, `rust-script`, `bun run` and `go run` make throwaway scripts cheap enough to write with full discipline.

1. Find the language from the file extension or the request.
2. Read with `read` the README of that language, whole, then every file it tells you to load for the task:

| Files or words | Read first |
|---|---|
| `.py`, `.pyi`, "Python" | `references/python/README.md` |
| `.rs`, `Cargo.toml`, "Rust" | `references/rust/README.md`. If the change touches `unsafe`, `*mut`, `*const`, `MaybeUninit`, FFI, `unsafe impl Send/Sync` or a hand-made lock-free primitive, also `references/rust-ub/README.md` and every other file in `references/rust-ub/` |
| `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, "TypeScript", "JavaScript" | `references/typescript/README.md` |
| `.go`, `go.mod`, `go.sum`, `.golangci.yml`, `*.proto` beside a Go module, "Go", "Golang" | `references/go/README.md` |
| A test, in any language: written, changed, judged or deleted | the README of its language, `references/testing.md` and `references/junk-tests.md` |
| A page or other surface a browser shows | the README of its language, and the `frontend` skill before the first line; it is finished when the `visual-qa` skill has passed on the real page |
| Code written, fixed or restructured where a second caller or event (cancel, retry, time limit, close, reconnect) can come between two steps of one operation | the README of its language and `references/tla.md`, before the first line. Check the order with a model, or say in the reply why nothing can come between the steps |

3. A race, or any change where a second call or event can come between two steps: the repair is not done until a model of the steps under `specs/tla/` broke before it and passes after it, run with `npx tla <model> -noTE`. How: `references/tla.md`. A probe that once gives the right count proves one order only.
4. Only then apply the axioms below and the iron list of that language.

The same holds for manifests: `pyproject.toml`, `Cargo.toml`, `package.json`, `tsconfig.json`, `.oxlintrc.json`, `.oxfmtrc.json`, `biome.json`, `go.mod`, `go.sum`, `.golangci.yml`, `Taskfile.yml`, `buf.yaml`, `sqlc.yaml`. When the work drifts from the rules, read the reference again.

## 1. Seven axioms

Every recipe in `references/` follows from these. They are not taste.

0. **Unwritten code is best.** First understand the problem and follow the real flow from end to end. Then stop at the first step that holds: is it needed at all (YAGNI)? Does this codebase already have it (reuse, do not rebuild)? The standard library? A native platform feature? An installed dependency? One line? Only then write the least that works. Decide fast, do not write an essay about it. A small diff in the wrong place is a second bug. **A bug fix removes the cause.** The ticket names a symptom: search every caller of the function you change and fix the shared seam once, since one guard at the source beats one guard per caller and a fix on the named path only leaves the sibling broken.
1. **Types are the proof.** Illegal states cannot be represented. A bug that can be a type error must be one; the checker is the cheapest test there is.
2. **Parse at the boundary, once.** Untrusted input becomes a typed value where it enters (Pydantic v2, `serde` derive, Zod). Inside, code takes typed values and never checks them again.
3. **One name, one concept.** `UserId` is no `string`, seconds are no milliseconds: `NewType`, newtype structs, branded types, named Go types.
4. **Variants are matched exhaustively.** `match` + `assert_never`, Rust `match`, `switch` + `assertNever`, Go type switch + the `exhaustive` linter. Never `if`/`elif`/`else` on a tagged variant: it swallows new cases silently.
5. **Trust what the framework guarantees.** No null check on a value the types prove, no `try` around code that cannot throw, no `unwrap`/`!`/`as` over a contract that belongs in a type, no guard for a case you cannot name. Check only at boundaries.
6. **Tests record behavior and count only if they can fail.** Read the tests of the area before you change it; a wrong one is a finding, never something to edit green. Reproduce a bug before the fix. Add a test only where the repository keeps tests for that behavior, a regression would otherwise slip through, and the four questions of `references/testing.md` have an answer. See it go red once.

## 2. What to read for what

| Topic | Read |
|---|---|
| Four questions before a test, pyramid, Given/When/Then, mocks, prompt tests, testing the test | `references/testing.md` |
| Kinds of tests that guard nothing, what stays, how a deletion is proven | `references/junk-tests.md` |
| Iron list across the four languages, canonical libraries of 2026, toolchain and gate commands, dependency upgrades | `references/stack.md` |
| The four code smells with measuring and splitting | `references/code-smells.md` |
| Any change to log lines, logger setup, a new service entry point or error handling at a boundary: read **before** the change | `references/logging.md` |
| After writing: measure, review, refactor | `references/review-loop.md` |

Short form of what these hold:

- **Smells.** (1) A file over 250 pure LOC is a defect, not a hint: split by responsibility with the `refactor` skill before adding lines; only an indivisible unit carries `// allow: SIZE_OK — <reason>`. Count with `awk '!/^[[:space:]]*$/ && !/^[[:space:]]*(\/\/|#|--)/' <file> | wc -l`. (2) More than 3 parameters, also when smuggled through a dict, kwargs, `...args` or a one-use options object: group them into a typed value. (3) Re-checking after a delete, setter, write or insert: delete the check, the contract is the proof. (4) Negative names (`isNotValid`, `DisableLogging`): use the positive form; guard clauses and filters may negate. Smells 2 to 4 need a fix or a specific reason.
- **Logging.** The project's practice wins: a project with its own logger gets only that one, a project without logging gets none uninvited. The level comes from who reads it, lines sit at decision points, messages stay fixed and data goes in fields.
- **Upgrades.** A `0.x` minor bump is a major one. Search the repository for the old version string before you commit a bump. Never merge a lockfile by hand; take one side and let the package manager regenerate it.
- **Defaults.** A library constructor without timeouts, pool limits or schema is a bug; each language reference gives the production defaults. `"strict": true` alone is not strict.

## 3. Language references

Read the README of the language first; it says which of these to load.

**Python** (`references/python/`): `pyproject-strict.md` (pyproject, basedpyright, ruff), `type-patterns.md` (`NewType`, `Final`, `TypeGuard`, `Protocol`), `data-modeling.md` (Pydantic, dataclass, TypedDict, StrEnum), `error-handling.md` (typed exceptions, exhaustive match, union returns), `async-anyio.md` (task groups, cancel scopes, channels), `httpx2-optimization.md` (HTTP/2, brotli and zstd, pool tuning), `orjson-stack.md` (hot paths: FastAPI, `model_dump_json` against orjson, Redis, queues, logs), `data-processing.md` (polars and duckdb, never pandas), `fastapi-stack.md` (with SQLAlchemy 2 async), `pydantic-ai.md`, `textual-tui.md`, `one-liners.md` (PEP 723 scripts), `libraries.md` (canonical defaults).

**Rust** (`references/rust/`; the README sets five pillars, namely explicit allocation, proof at compile time, no hidden cost, invariants in types and deterministic cleanup, plus its own review checklist): `zero-cost-safety.md` (arenas, `const fn`, zero-allocation APIs, bitfields, scope guards, errdefer-like and Zig-like patterns), `cargo-strict.md` (lints, profiles, workspace), `type-state.md` (type-state and newtypes, the `Point<Screen>` rule), `unsafe-discipline.md` (safe wrapper, SAFETY comment, Miri proof), `async-tokio.md` (JoinSet, cancellation, select, blocking work), `concurrency.md` (locks, atomics, channels, loom), `axum-stack.md` (axum, sqlx, tracing, tower), `clap-stack.md` (clap, color-eyre, tracing, indicatif), `api-design.md` (naming, conversions, traits, rustdoc sections), `macros.md` (declarative and procedural), `proptest-insta.md` (property and snapshot tests, where tests go, doctests), `one-liners.md` (`rust-script`), `libraries.md` (canonical defaults). Any `unsafe`, FFI, `MaybeUninit` or lock-free work: all of `references/rust-ub/`: `references/rust-ub/README.md`, `references/rust-ub/ub-taxonomy.md`, `references/rust-ub/miri-sanitizers-loom.md`.

**TypeScript** (`references/typescript/`): `oxc-lint.md` (oxlint, oxfmt, tsgolint and the local plugin; Biome where it is already used), `tsconfig-strict.md`, `type-patterns.md` (brands, `as const`, `satisfies`, narrowing, `assertNever`), `data-modeling.md` (type, interface or Zod; readonly; parse, don't validate), `error-handling.md` (Result, typed errors, union or throw, `AbortSignal` timeouts), `bootstrap.md` (Bun, pnpm, Hono, Vite), `backend-hono.md` (hono-openapi, Scalar, Swagger, Zod v4).

**Go** (`references/go/`): `libraries.md` (gin or chi, sqlc, slog, why this stack in 2026), `golangci-strict.md` (the v2 config with a reason per linter), `bootstrap.md` (layout, Taskfile, CI, `go.mod`), `type-patterns.md` (named types, smart constructors, sealed interfaces, generics), `data-modeling.md` (three layers: validator/v10, smart constructor, sqlc), `error-handling.md` (`errors.Is`/`errors.As`, typed errors, `%w`, no panic), `concurrency.md` (`context`, `errgroup`, channels, locks, `-race`, `goleak`), `backend-stack.md` (gin, slog, validator, pgx; middleware order, SSE, WebSocket), `grpc-connect.md` (Connect-Go first, grpc-go as fallback, protovalidate, Buf), `cobra-stack.md` (cobra, slog, huh), `sqlc-pgx.md` (with goose and testcontainers), `bubbletea-v2.md` (CJK and IME), `testing.md` (Given/When/Then, tables, fakes over mocks, autogold, rapid), `one-liners.md` (`go run` scripts).

## 4. Tools of this skill

| Script | Does |
|---|---|
| `python3 <skill>/scripts/check-python.py <paths>` | 16 rules for Python (and syntax errors), needs Python 3.10 or newer (`uv run` works too) |
| `node <skill>/scripts/check-rust.mjs <files>` | text rules for Rust; clippy, miri and nextest do the rest |
| `node <skill>/scripts/check-typescript.mjs <paths>` | 13 rules, run from the project so its own `typescript` is used |
| `node <skill>/scripts/check-go.mjs <files>` | text rules for Go; golangci-lint, nilaway and `-race` do the rest |
| `node <skill>/scripts/check-test-junk.mjs <paths>` | 7 rules for the tests of all these languages: pinned prose, searched source, fixed waits, `.only`, skipped, compared with itself, lower bounds |
| `node <skill>/scripts/mutation-proof.mjs --file <source> --find <text> --replace <text> --test '<label>=<command>'` | breaks one place, shows which tests notice, puts the file back |
| `node <skill>/scripts/new-project.mjs <python\|rust\|typescript\|go> <name>` | a new project with the strict configuration of the references |
| `node <skill>/scripts/new-script.mjs <name> [--deps <dep>]` | a PEP 723 script with the uv header |

All four language checkers also report a file with more than 250 lines of code. Exit 0 means clean, 1 means findings, 2 means a wrong call. A finding is fixed, or carries the opt-out marker the reference names together with a reason. The scripts install nothing; when a project tool is missing, tell the user the command from the reference.

## 5. Before you say done

The loop in `references/review-loop.md` runs after every piece of written code, without exception: measure every touched file, read the number (over 200 is a warning, over 250 a defect), answer all eleven review questions in your reply, and fix what fails. Then run the gate commands of `references/stack.md` for the language. When a smell fired or more than two answers failed, continue with the `refactor` skill; for a branch full of generated patterns, with the `remove-ai-slops` skill. A user-visible result is checked through its real surface, not only by green unit tests.
