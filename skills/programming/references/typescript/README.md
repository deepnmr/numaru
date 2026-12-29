# TypeScript

Current TypeScript: strict types, a fixed stack, correct async.

## Mindset

Let the compiler prove the code. Shape types so a bad state cannot be written down. Parse input
where it arrives. Each function states a contract, and the types hold it to that contract.

## Hard rules

These choices are made on purpose. Breaking one is a defect, not a question of taste.

### Toolchain

| Job | Pick | Not allowed |
|---|---|---|
| Runtime | Bun (runs TS natively, one binary) | ts-node, tsx |
| Packages | Bun (`bun install`); `pnpm` when Node is forced | npm, yarn (unless the workspace forces it) |
| Lint and format | oxlint (type-aware with oxlint-tsgolint) and oxfmt; Biome where the repository already uses it | ESLint or Prettier in a new project; two linters on the same files |
| Type check | `tsc --noEmit` on a strict config | skipping the check |
| Web | Hono | Express |
| Validation | Zod | class-validator, joi, yup |
| Tests | `bun test` or vitest | jest |
| ORM | Drizzle | TypeORM, Prisma (unless the project already has it) |

### Iron list (14 rules)

1. **Readonly first.** Every property of a `type` or `interface` is `readonly`, and arrays are
   `readonly T[]`. Allow mutation only when mutating is the stated job of the value.
2. **Brand distinct IDs.** Write `type InvoiceId = Brand<string, "InvoiceId">`. Where a branded
   type exists, never hand over a bare `string`.
3. **Exhaustive switch.** A `switch` over a discriminated union always ends with
   `default: assertNever(x)`. Cases never fall through.
4. **No `any`.** It is banned in annotations, parameters and return types. Take `unknown` and
   narrow it.
5. **No type assertions.** `as any` and `as unknown` are banned. `as const` and `satisfies` are
   allowed.
6. **No non-null assertion.** Postfix `x!` is banned. Narrow, or use optional chaining (`x?.y`).
7. **No `@ts-ignore` and no `@ts-expect-error`.** Repair the type instead.
8. **No `enum`.** Use an `as const` object plus a literal union type.
9. **Zod at the edges.** Anything external (API, user, file) goes through a Zod schema. Internal
   data uses plain types.
10. **Errors carry types.** Domain errors are `Error` subclasses with typed fields; never
    `throw new Error("bare string")`. Return a Result when the caller is one or two levels up
    and must deal with the failure. Throw when the failure has to cross many layers.
11. **`as const` on constants.** Constant objects and arrays at module level get `as const`.
12. **`import type`.** Imports used only as types are written `import type`;
    `verbatimModuleSyntax` enforces this.
13. **Named exports only.** No `export default`, except where a framework demands it (Next.js
    pages and the like).
14. **No empty catch, no swallowing catch.** A `catch` block either (a) narrows the error with
    `instanceof` and handles each case, or (b) throws again. An empty block, or
    `catch (e) { console.error(e) }` with neither narrowing nor rethrow, is banned because it
    buries bugs. Top-level boundaries (CLI entry, HTTP handler) opt out with
    `// no-excuse-ok: catch`.

### Picking a data construct

| Case | Construct |
|---|---|
| User input, API request or response | Zod schema + `z.infer` |
| Value object used only internally | `readonly` fields on a `type` |
| Function with several outcomes | discriminated union with a `kind` field |
| Contract that implementations follow | `interface` |
| Fixed set of constants | `as const` + literal union |
| Distinct primitive (InvoiceId vs CustomerId) | branded type |
| Key-value map | `Record<K, V>` or an index signature |

**Single rule:** data crossing a trust boundary goes through Zod. All other data is a plain
`type` with `readonly` fields.

The full flowchart and comparison are in `references/typescript/data-modeling.md`.

### Where readonly is waived

- **Framework state** such as React `useState` or signals: the framework owns it.
- **Builders and accumulators** (buffer, cache): the object is there to change. Say why in a
  comment.
- **ORM writes:** Drizzle insert and update objects.

### Why an empty or unhandled catch is banned

Whatever a `catch` receives is `unknown`. The language gives no type safety there; you earn it
with `instanceof`. A plain `catch (e) { console.error(e) }` treats a `TypeError`, a `RangeError`
and your own domain errors exactly alike, and when a new error type shows up nothing warns you.

```typescript
// BANNED: empty bodies
try { await loadInvoices() } catch {}
try { await loadInvoices() } catch (err) { /* TODO */ }

// BANNED: logs and moves on, no narrowing, no rethrow
try {
  const invoices = await billing.get("/invoices")
} catch (err) {
  console.error("invoice load failed", err)
}

// GOOD: narrow, handle the known case, let the rest escape
try {
  const invoices = await billing.get("/invoices")
} catch (err) {
  if (err instanceof HttpError) {
    logger.warn(`billing answered ${err.status}: ${err.message}`)
    return cachedInvoices
  }
  throw err
}

// GOOD: the process entry point is the one place a catch-all belongs
async function main(): Promise<void> {
  try {
    await serve()
  } catch (err) { // no-excuse-ok: catch
    console.error("fatal:", err)
    process.exit(1)
  }
}
```

### Default libraries

| Area | Library | Why |
|---|---|---|
| HTTP framework | Hono | small, runs on many runtimes, middleware, OpenAPI |
| Validation | Zod | checks at run time and infers the type |
| ORM | Drizzle | typed SQL without a codegen step |
| HTTP client | `ky` | thin wrapper over fetch (5KB): throws on non-2xx, retry, timeout, hooks, prefixUrl; works in browser, Node, Bun and Deno |
| HTTP client (throughput) | `undici` direct API | Node backends that need connection pooling, HTTP/2 or pipelining |
| Tests | `bun test` / vitest | fast and ESM-native |
| Logging | `pino` | fast, emits structured JSON |
| CLI | `@clack/prompts` + `commander` | interactive prompts plus argument parsing |

> **HTTP client rule.** Production code never calls bare `fetch()`. It brings no retry, no
> timeout and no error policy, so it fails silently in the middle of an incident. Install
> **`ky`** by default. Switch to the **`undici`** direct API when a Node backend sends high
> request volume or needs connection pooling, HTTP/2 or pipelining. ~~`axios`~~ is forbidden
> since its supply-chain compromise (2026-03). `node-fetch` is not needed: Node 18+ ships fetch.

## tsconfig: one strict config

Scaffold a project with all strict defaults in place:

```bash
node <skill>/scripts/new-project.mjs typescript billing-api
node <skill>/scripts/new-project.mjs typescript billing-api --path ./workspace
```

It writes `package.json` (Hono, Zod, oxlint, oxfmt, oxlint-tsgolint), an ultra-strict `tsconfig.json`, `.oxlintrc.json`,
`.oxfmtrc.json` with the local plugin under `lint/oxlint-plugin/`, `src/index.ts` with its test, and `.gitignore`. Inside a
folder that already uses Biome it writes `biome.json` instead. It works on macOS, Linux and Windows.

To set up by hand: run `bunx tsc --init`, then read `references/typescript/tsconfig-strict.md`
for the complete strict config.

Flags that matter on top of `"strict": true`:

| Flag | Catches |
|---|---|
| `noUncheckedIndexedAccess` | `arr[0]` becomes `T \| undefined`, so you must check it |
| `exactOptionalPropertyTypes` | `{ x?: string }` is not the same as `{ x: string \| undefined }` |
| `verbatimModuleSyntax` | type-only imports must be `import type` |
| `noFallthroughCasesInSwitch` | a missing `break` / `return` |
| `noPropertyAccessFromIndexSignature` | `.key` on an index signature; bracket access is required |

## Load on demand

Read these with `read` only when the task needs them, not all up front.

| Topic | File |
|---|---|
| Lint and format: oxlint, oxfmt, tsgolint, the local plugin, and what Biome holds beside them | `references/typescript/oxc-lint.md` |
| Strict tsconfig, and the Biome config of a project that uses Biome | `references/typescript/tsconfig-strict.md` |
| Type patterns: branded, as const, satisfies, narrowing, assertNever | `references/typescript/type-patterns.md` |
| Data modeling: type vs interface vs Zod, readonly, parse don't validate | `references/typescript/data-modeling.md` |
| Error handling: Result, typed errors, union vs throw | `references/typescript/error-handling.md` |
| Starting a project: Bun, pnpm, Hono, Vite | `references/typescript/bootstrap.md` |
| Hono backend: hono-openapi, Scalar, Swagger | `references/typescript/backend-hono.md` |

This file, `references/typescript/README.md`, is the index of the 8 TypeScript references.

## No-excuse checker

`scripts/check-typescript.mjs` finds the violations below. Run it after every editing session:
`node <skill>/scripts/check-typescript.mjs <paths>`.

| Rule ID | Flags | Escape hatch |
|---|---|---|
| `no-any-assertion` | `as any` | none, redesign the types |
| `no-unknown-assertion` | `as unknown` | none, redesign the types |
| `no-ts-ignore` | `@ts-ignore` | none, fix the type |
| `no-ts-expect-error` | `@ts-expect-error` | none, fix the type |
| `no-enum` | an `enum` declaration | none, use `as const` |
| `no-non-null-assertion` | postfix `x!` | none, narrow or use `?.` |
| `no-throw-literal` | `throw "text"` / `throw 123` | none, throw an Error subclass |
| `no-mutable-export` | `export let` / `export var` | none, use `export const` |
| `no-any-annotation` | `: any` on a parameter, return or variable | `// no-excuse-ok: any` |
| `no-explicit-any-return` | `(): any` or `(): Promise<any>` | `// no-excuse-ok: any` |
| `empty-catch` | `catch { }` or `catch (e) { }` with nothing inside | `// no-excuse-ok: catch` |
| `catch-without-narrowing` | `catch (e)` with neither `instanceof` nor rethrow | `// no-excuse-ok: catch` |
| `oversized-file` | more than 250 lines of code, blank lines and comments not counted | `// allow: SIZE_OK — <reason>` in the first 10 lines |

A `no-excuse-ok` comment stands on the line that is reported; for the two catch rules that is the line
of the `catch`.

oxlint covers further rules (`no-explicit-any`, `no-non-null-assertion`, `no-default-export`,
`consistent-type-imports`, and with `--type-aware` floating promises and exhaustive switches; `oxc-lint.md`). The
script catches what no linter sees.

## Tests

Tests are held to the same bar, with a few exceptions set as overrides of the lint config:

| Allowed in tests | Reason |
|---|---|
| `expect()` assertions | that is what a test is |
| Magic numbers | they are test data |
| Mutable fixtures without readonly | setup and teardown mutate |

The iron list still holds in tests: branded types, typed errors, exhaustive switch. So do the four
questions of `references/testing.md`. Private members are reached through the public border, never
as `object["member"]`: such a test copies the implementation and breaks when only the inside changes.

## Legacy code

When you touch a file that predates these rules, **write the new code strictly and leave the
old code alone in that change.** The size limit is the exception: before you add lines to a file that
is already over 250, move the unit you are touching into a file of its own.

## When this applies

Every `.ts`, `.tsx`, `.mts` and `.cts` file you create or change, and `.js`, `.jsx`, `.mjs` and `.cjs`
too: the same design, lint and test rules, without what only TypeScript can write. The checker above
reads TypeScript only. One-off scripts get the same treatment.
