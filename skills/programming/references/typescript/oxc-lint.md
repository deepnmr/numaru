# Lint and format: oxlint, oxfmt and tsgolint

A new TypeScript or JavaScript project lints with **oxlint** (type-aware through **oxlint-tsgolint**) and formats with
**oxfmt**, with the two rules of this skill as a local plugin. A repository that already uses Biome, ESLint or Prettier
keeps it: never move a working toolchain as a side job, and never run two linters over the same files.

```bash
bun add --dev oxfmt@0.83.0 oxlint@1.98.0 oxlint-tsgolint@7.1.2000
bunx oxlint --type-aware --deny-warnings
bunx oxfmt --check
bunx tsc --noEmit
```

`node <skill>/scripts/new-project.mjs typescript <name>` writes all of it. By hand, copy from
`<skill>/scripts/templates/ts/` into the project root: `oxlintrc.json` as `.oxlintrc.json`, `oxfmtrc.json` as
`.oxfmtrc.json`, and the folder `plugin/` with its `LICENSE` as `lint/oxlint-plugin/`. The plugin is plain ESM, so `package.json` has
`"type": "module"`. The versions are pinned: JS plugins of oxlint are experimental, so an upgrade is tried on these
templates first. Inside a folder that has `biome.json` or `biome.jsonc` the scaffold writes a Biome project instead
(`--lint oxc` or `--lint biome` decides by hand); that setup is in `tsconfig-strict.md`.

`--type-aware` needs `oxlint-tsgolint` and a TypeScript project it can read. Where it cannot run (plain JS, an unsupported
platform), run `oxlint --deny-warnings` and say that the type-aware rules did not run. It never replaces `tsc --noEmit`.

## The configuration

`.oxlintrc.json` turns the `correctness` and `suspicious` categories into errors and adds the rules in the table below.
Its overrides: the copy rule holds for `src/**`, `apps/*/src/**` and `packages/*/src/**`, not for tests, fixtures,
generated or vendored files; `src/index.ts` (Hono wants a default export there) and the plugin files may export a default.
Remove the `src/index.ts` exception where no framework needs it, and set the source globs to the real roots.

`.oxfmtrc.json`: 100 columns, two spaces, semicolons, double quotes. `oxfmt` writes, `oxfmt --check` gates. It also keeps
`package.json` in its own key order, so a manifest that a program writes follows that order. A suppression directive
stands on its own line, with its reason after `--` or in a comment on the line above.

## The local plugin

- `no-em-dash-copy`: an em dash in a string, a template part or JSX text fails with "No em dashes in product copy. Use a
  period, comma, colon, or parentheses instead." An escaped `\u2014` counts; comments and regular expressions do not.
  Rewrite the sentence (a pair of dashes becomes parentheses or commas); the rule has no automatic fix.
- `require-suppression-reason`: an `oxlint-disable` or `eslint-disable` directive without `-- reason` and without a
  comment on the line above fails, and so does `@ts-expect-error`, `@ts-ignore` or `@ts-nocheck` without a reason behind
  or above it. Enabling again needs none. A reason is no permission: the strict config still bans every type suppression.

Both follow pingdotgg/t3code at d7f3b72 (MIT; the notice is in `lint/oxlint-plugin/LICENSE`, the originals in
`third-party/programming/t3code-oxlint`).

## What each tool holds, measured

Run on 2026-12-30 over one file that breaks each rule once: oxlint 1.98.0 with oxlint-tsgolint 7.1.2000 and the config
above, against Biome 2.6.12 with the `biome.json` of this skill, and against Biome with every matching rule turned on,
nursery included. A dash means the tool said nothing.

| What the skill asks | oxlint + tsgolint | Biome, this skill's config | Biome, all rules on |
|---|---|---|---|
| no explicit `any` | `typescript/no-explicit-any` | `noExplicitAny` | same |
| no `x!` | `typescript/no-non-null-assertion` | `noNonNullAssertion` | same |
| `import type` for types | `typescript/consistent-type-imports` | `useImportType` | same |
| no `@ts-ignore` | `typescript/ban-ts-comment` | `noTsIgnore` | same |
| named exports | `import/no-default-export` | - | `noDefaultExport` |
| no parameter reassignment | `no-param-reassign` | `noParameterAssign` | same |
| no unused variables | `no-unused-vars` | `noUnusedVariables` | same |
| no empty `catch` | `no-empty` | - | `noEmptyBlockStatements` |
| no switch fallthrough | `no-fallthrough` | `noFallthroughSwitchClause` | same |
| `const` where nothing reassigns | `prefer-const` | `useConst` | same |
| no `{}` and `String` types | `typescript/no-empty-object-type`, `no-wrapper-object-types` | `noBannedTypes` | same |
| no floating promise | `typescript/no-floating-promises` | - | `nursery/noFloatingPromises` |
| no promise in a condition | `typescript/no-misused-promises` | - | `nursery/noMisusedPromises` |
| no async callback where a void one is expected | `typescript/no-misused-promises` | - | - |
| exhaustive switch over a union | `typescript/switch-exhaustiveness-check` | - | `nursery/useExhaustiveSwitchCases` |
| no unused expression | `no-unused-expressions` | - | - |
| no em dash in product copy | `programming/no-em-dash-copy` | - | - |
| a reason on every suppression | `programming/require-suppression-reason` | only its own `biome-ignore` | same |

oxlint holds every row; the promise and switch rows come from the TypeScript compiler through tsgolint, where Biome
infers types on its own and missed the async callback. `as` assertions, enums and a `catch` that never narrows are no
rule of either tool: `scripts/check-typescript.mjs` finds them. Before adding a rule, look it up in the installed
`node_modules/oxlint/configuration_schema.json` or with `oxlint --rules`; do not translate names from ESLint or Biome by
guess.
