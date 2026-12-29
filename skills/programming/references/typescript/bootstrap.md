# Bootstrap: runtime, package manager, tooling

Runtime, package manager, framework and toolchain are picked in the first minute of a project
(or a script) and their cost adds up from then on. A poor default costs hours every week. These
are the defaults for 2026.

## Choosing the runtime

```
CLI, script or single-binary tool
  -> Bun: single executable, hot reload, native TS.
     Run it with `bun run script.ts`; there is no build step.

Backend service
  edge platform (Cloudflare Workers, Vercel, Deno Deploy) -> whatever the platform runs
  runtime supported by Bun                                 -> Bun + Hono
  Node-only dependency (sharp, native modules Bun cannot load) -> Node + Hono
  anything else                                            -> Bun + Hono

Frontend
  -> Vite, whatever the framework. Bun as package manager.

Library published to npm
  -> tsdown (or unbuild), targeting Node 20+. pnpm for monorepo workspaces.
```

## Bun by default

Bun covers:

- scripts and CLIs: `bun run` beats `tsx` and `ts-node` on speed;
- new backends: Hono runs natively, `bun --hot` gives hot reload;
- tests: `bun test` is built in and outruns vitest on small suites;
- packages: `bun install` is faster than `pnpm` and much faster than `npm`.

Pick Node instead when:

- a dependency has native modules Bun cannot load (rare in 2026; read the dependency's release
  notes);
- production runs on a Node-specific platform (a few serverless hosts do not run Bun yet);
- you are contributing to a project that is Node only.

`bunx` takes the place of `npx`, and `bun create` scaffolds projects.

## Package manager: pnpm over npm

When Node is required, use pnpm. NEVER npm, except in legacy projects you do not control.

pnpm, because:

- its content-addressable store uses about 10x less disk on a machine with many projects;
- its strict `node_modules` layout makes phantom dependencies fail at install time instead of
  at run time;
- workspaces are first-class;
- it is a lot faster than npm.

Not yarn, because:

- yarn classic is no longer maintained;
- yarn berry's PnP mode breaks editor tooling more often than it should;
- pnpm now covers every yarn berry feature people actually rely on.

Not npm, because:

- it is the slowest of the three;
- it had no real workspace support until recently;
- it allows phantom dependencies by default.

```bash
# move an npm or yarn project to pnpm
pnpm import          # turns package-lock.json or yarn.lock into pnpm-lock.yaml
rm -rf node_modules package-lock.json yarn.lock
pnpm install
```

## Backend framework: Hono

Every new HTTP service uses Hono, because it:

- is type-safe end to end, with request and response types flowing through middleware;
- runs on the edge and elsewhere: Bun, Node, Cloudflare Workers, Deno, AWS Lambda;
- beats Express, Fastify and most peers in synthetic benchmarks;
- is maintained, opinionated and well documented.

With Hono, ALWAYS add `hono-openapi`, `@scalar/hono-api-reference` and `@hono/swagger-ui`. The
full setup, including an `app.ts` ready to copy, is in `references/typescript/backend-hono.md`.

NEVER, for a new service:

- Express. It is the COBOL of Node: it works, and it loses every benchmark.
- Fastify. Hono has better TypeScript ergonomics.
- NestJS. Its Angular-style DI and decorators are overkill for about 95% of services.
- Bare `Bun.serve` or `node:http`, unless there is a specific reason. You lose middleware,
  routing and validation and end up rebuilding all of it.

## Frontend tooling: Vite

Every frontend uses Vite. It replaces webpack, parcel and rollup used as an app bundler, and it
works with React, Vue, Svelte, Solid, Preact and vanilla.

```bash
bun create vite storefront -- --template react-ts
cd storefront
bun install
bun run dev
```

## Lint and format: oxlint and oxfmt

A new project lints with oxlint, type-aware through oxlint-tsgolint, and formats with oxfmt; the configs and the local
plugin are in `oxc-lint.md` and the scaffold writes them:

```bash
bun add --dev oxfmt@0.83.0 oxlint@1.98.0 oxlint-tsgolint@7.1.2000
bunx oxlint --type-aware --deny-warnings && bunx oxfmt --check
```

A repository that already uses Biome stays with it. Its `biome.json` at the least:

```json
{
  "$schema": "./node_modules/@biomejs/biome/configuration_schema.json",
  "formatter": { "enabled": true, "indentStyle": "space", "indentWidth": 2 },
  "linter": { "enabled": true, "rules": { "preset": "recommended" } },
  "assist": { "actions": { "source": { "organizeImports": "on" } } }
}
```

ESLint is acceptable only when:

- you depend on an ESLint plugin that oxlint has no equivalent for (oxlint runs many ESLint plugins natively and others as JS plugins);
- you are contributing to a project that already uses ESLint.

Never run both; choose one.

## Test runner: bun test or vitest

| Runner | When |
|---|---|
| `bun test` | a Bun project with simple unit tests and no TypeScript path aliases that need Vite-style resolution |
| `vitest` | a Vite frontend, heavier test infrastructure (DOM tests, snapshots, in-browser tests), or a vitest-only feature |

NEVER Jest in a new project. Its CommonJS-first design fights every modern Node or TS setup.

## TypeScript config

A backend on Bun and Hono uses this `tsconfig.json`:

```json
{
  "compilerOptions": {
    "esModuleInterop": true,
    "exactOptionalPropertyTypes": true,
    "isolatedModules": true,
    "lib": ["ESNext"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "noEmit": true,
    "noFallthroughCasesInSwitch": true,
    "noImplicitReturns": true,
    "noUncheckedIndexedAccess": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "strict": true,
    "target": "ESNext",
    "types": ["bun-types"],
    "verbatimModuleSyntax": true
  },
  "include": ["src/**/*", "tests/**/*"]
}
```

- `verbatimModuleSyntax: true` requires an explicit `import type { ... }` for type-only imports,
  which matches the no-excuse rule on type-only imports.
- `noEmit: true`, because `bun run` and `bun build` do the compiling. `tsc` only type-checks.

The fully strict variant is in `references/typescript/tsconfig-strict.md`.

## Quick start: Bun + Hono backend

```bash
mkdir billing-api && cd billing-api
bun init -y
bun add hono zod hono-openapi @hono/swagger-ui @scalar/hono-api-reference
bun add --dev oxfmt@0.83.0 oxlint@1.98.0 oxlint-tsgolint@7.1.2000 typescript
# then copy .oxlintrc.json, .oxfmtrc.json and lint/oxlint-plugin/ (oxc-lint.md)
```

Scripts in `package.json`:

```json
{
  "scripts": {
    "build": "bun build --outdir dist --target bun src/index.ts",
    "dev": "bun run --hot src/index.ts",
    "lint": "oxlint --type-aware --deny-warnings && oxfmt --check",
    "start": "bun run src/index.ts",
    "test": "bun test",
    "typecheck": "tsc --noEmit"
  }
}
```

Add the `app.ts` from `references/typescript/backend-hono.md`. In about 15 minutes you have a
service that is documented, validates its input and emits an OpenAPI spec.

## When not to start from scratch

| Situation | Use |
|---|---|
| Internal tool with auth, admin and dashboards | Next.js (full stack), which wires a lot for free |
| Docs site | VitePress or Astro |
| Real-time features (WebRTC, complex sockets) | Bun + Hono + a real-time library |
| SPA with heavy data needs | Vite + React + TanStack Router + TanStack Query |

Greenfield backend services: Bun + Hono, always.
