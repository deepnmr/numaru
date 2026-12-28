# Hono backend stack (2026)

- **Stack:** `hono` + `hono-openapi` + `@scalar/hono-api-reference` + `@hono/swagger-ui`
- **Runtime:** Bun, TypeScript first
- **Validator:** Zod v4. It implements Standard Schema, so OpenAPI output needs no extra
  packages.

## 1. Versions (latest stable)

| Package | Range | Where the number comes from |
|---|---|---|
| `hono` | `^4.12.5` | [peer dependency of the Scalar integration](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/integrations/hono/package.json#L66) |
| `hono-openapi` | `^1.3.0` | [npm](https://registry.npmjs.org/hono-openapi), released 2 Mar 2026 |
| `@scalar/hono-api-reference` | `^0.10.11` | [npm](https://www.npmjs.com/package/@scalar/hono-api-reference), released 28 Apr 2026 |
| `@hono/swagger-ui` | `^0.6.1` | [npm](https://www.npmjs.com/package/@hono/swagger-ui), released Apr 2026 |
| `zod` | `^4.4.1` | [npm registry](https://registry.npmjs.org/zod), newest stable v4 |

Dependency section of `package.json`:

```json
{
  "devDependencies": {
    "@types/bun": "latest",
    "typescript": "^5.8.0"
  },
  "dependencies": {
    "@hono/swagger-ui": "^0.6.1",
    "@scalar/hono-api-reference": "^0.10.11",
    "hono": "^4.12.5",
    "hono-openapi": "^1.3.0",
    "zod": "^4.4.1"
  }
}
```

`hono-openapi` declares these peer dependencies, which current package managers install for
you ([its package.json](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/package.json#L50-L65)):

| Peer | Range |
|---|---|
| `@hono/standard-validator` | `^0.2.0` |
| `@standard-community/standard-json` | `^0.3.5` |
| `@standard-community/standard-openapi` | `^0.2.9` |
| `openapi-types` | `^12.1.3` |

## 2. A complete `app.ts`

Ready to copy. It mounts a health check, one documented GET, one validated POST, the spec, and
both doc UIs.

```typescript
import { swaggerUI } from "@hono/swagger-ui"
import { Scalar } from "@scalar/hono-api-reference"
import { Hono } from "hono"
import { describeRoute, openAPIRouteHandler, resolver, validator } from "hono-openapi"
import { z } from "zod"

// Schemas. Zod v4 speaks Standard Schema, so hono-openapi reads them directly.
const InvoiceQuery = z.object({
  currency: z.string().optional(),
})

const NewInvoiceBody = z.object({
  customer: z.string(),
  totalCents: z.number().int().min(0),
})

const Ack = z.object({
  message: z.string(),
})

const app = new Hono()

// Liveness probe; nothing to validate.
app.get("/health", (c) => c.json({ status: "ok" }))

// GET with full OpenAPI metadata.
app.get(
  "/invoices/summary",
  describeRoute({
    summary: "Summarise open invoices",
    description: "Returns a short text about open invoices",
    tags: ["Invoices"],
    responses: {
      200: {
        description: "Summary text",
        content: { "application/json": { schema: resolver(Ack) } },
      },
    },
  }),
  validator("query", InvoiceQuery),
  (c) => {
    const { currency } = c.req.valid("query")
    return c.json({ message: `Open invoices in ${currency ?? "EUR"}` })
  },
)

// POST with a validated JSON body.
app.post(
  "/invoices",
  describeRoute({
    summary: "Issue an invoice",
    tags: ["Invoices"],
    responses: {
      200: {
        description: "Invoice issued",
        content: { "application/json": { schema: resolver(Ack) } },
      },
    },
  }),
  validator("json", NewInvoiceBody),
  (c) => {
    const invoice = c.req.valid("json")
    return c.json({ message: `Issued invoice for ${invoice.customer}` })
  },
)

// The generated OpenAPI document.
app.get(
  "/openapi.json",
  openAPIRouteHandler(app, {
    documentation: {
      info: {
        description: "Billing API described with OpenAPI",
        title: "Billing API",
        version: "1.0.0",
      },
      servers: [{ description: "Local", url: "http://localhost:3000" }],
    },
  }),
)

// Scalar reference UI.
app.get("/scalar", Scalar({ pageTitle: "Billing API Reference", theme: "saturn", url: "/openapi.json" }))

// Swagger UI next to it, reading the same spec.
app.get("/swagger", swaggerUI({ title: "Swagger UI", url: "/openapi.json" }))

// Bun picks up the default export. This is the framework exception to the named-exports rule.
export default app
```

## 3. `hono-openapi` API

### One import path

Everything comes from the package root. **There are no subpath exports** such as
`hono-openapi/zod` or `hono-openapi/valibot`; the package works through Standard Schema and
detects the validator vendor on its own.

| Export | Role |
|---|---|
| `describeRoute` | middleware that attaches OpenAPI metadata to a route |
| `describeResponse` | attaches response schemas directly to a handler |
| `validator` | validation middleware, a wrapper around `@hono/standard-validator` |
| `resolver` | wraps a Zod, Valibot or similar schema for use in OpenAPI responses |
| `openAPIRouteHandler` | serves the generated OpenAPI JSON document |
| `generateSpecs` | builds the spec in code, for example to cache it at build time |
| `loadVendor` | also exported from the middleware module |

Source: [`src/index.ts`](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/index.ts#L1-L9)
re-exports `generateSpecs` and `openAPIRouteHandler` from `handler.js`, and `describeResponse`,
`describeRoute`, `loadVendor`, `resolver` and `validator` from `middlewares.js`.

### `describeRoute()`

Adds OpenAPI metadata to any route. Response bodies use `resolver()`.

```typescript
app.get(
  "/invoices/:id",
  describeRoute({
    description: "Fetch one invoice by its ID",
    summary: "Get invoice",
    tags: ["Invoices"],
    responses: {
      200: {
        content: { "application/json": { schema: resolver(InvoiceSchema) } },
        description: "Invoice found",
      },
      404: { description: "No such invoice" },
    },
  }),
  getInvoice,
)
```

How it works ([`src/middlewares.ts`](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/middlewares.ts#L244-L254)):
the returned middleware only calls `next()`. The spec rides along as a property under a unique
symbol, which the spec generator reads later.

### `validator()`

Validates `query`, `json`, `param` or `form` and **adds the request schema to the OpenAPI
document by itself**. You do not write a `request` block in `describeRoute()`.

```typescript
validator("json", NewInvoiceBody)   // POST body
validator("query", InvoiceQuery)    // ?currency=EUR
validator("param", InvoiceParams)   // /invoices/:id
validator("form", UploadForm)       // multipart/form-data
```

How it works ([`src/middlewares.ts`](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/middlewares.ts#L199-L237)):
it takes `(target, schema, hook?, options?)`, builds the middleware with `sValidator(target,
schema, hook)`, and attaches the target plus the `resolver(schema, options)` output under the
same unique symbol.

### `openAPIRouteHandler()`: serving the spec

```typescript
app.get(
  "/openapi.json",
  openAPIRouteHandler(app, {
    documentation: {
      info: { title: "Billing API", version: "1.0.0" },
      servers: [{ url: "http://localhost:3000" }],
    },
  }),
)
```

How it works ([`src/handler.ts`](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/handler.ts#L42-L59)):
on the first request it calls `generateSpecs(hono, options, c)` and keeps the result; every
later request gets the cached document through `c.json`.

Mount path: `/openapi.json` is the usual choice. Some projects use `/openapi/spec.json`, for
example [NamesMT/starter-monorepo](https://github.com/NamesMT/starter-monorepo/blob/main/apps/backend/src/openAPI.ts).

## 4. `@scalar/hono-api-reference`

### Import

```typescript
import { Scalar } from "@scalar/hono-api-reference"
```

`apiReference` is still exported, but only as a deprecated alias of `Scalar`
([PR #5297](https://github.com/scalar/scalar/pull/5297); see
[`integrations/hono/src/index.ts`](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/integrations/hono/src/index.ts#L1-L9),
which exports `Scalar` and `Scalar as apiReference` with a `@deprecated` tag). Use `Scalar`.

### Where to mount it

- `/scalar`, the same name as the middleware
- `/docs`, a generic docs path
- `/openapi/ui`, under the OpenAPI prefix

### Options

The middleware takes the **universal Scalar configuration** plus two Hono-specific extras,
`pageTitle` and `cdn`.

```typescript
app.get("/scalar", Scalar({
  // where the spec lives (required)
  url: "/openapi.json",

  // look
  theme: "saturn",               // alternate | default | moon | purple | solarized
                                 // | bluePlanet | deepSpace | saturn | kepler
                                 // | elysiajs | fastify | mars | laserwave | none
  pageTitle: "Billing API Docs", // the HTML <title>
  favicon: "/favicon.svg",
  customCss: ".sidebar { ... }", // injected as a <style> block
  metaData: { title: "..." },    // SEO meta tags, unhead format

  // behaviour
  darkMode: true,
  forceDarkModeState: "dark",    // dark | light
  hideDarkModeToggle: false,
  hideModels: false,
  hideSearch: false,
  hideTestRequestButton: false,
  layout: "modern",              // modern | classic
  showOperationId: false,
  showSidebar: true,

  // servers and proxy
  baseServerURL: "http://localhost:3000",
  proxyUrl: "https://proxy.scalar.com",
  servers: [{ url: "http://localhost:3000" }],

  // asset source
  cdn: "https://cdn.jsdelivr.net/npm/@scalar/api-reference",

  // advanced
  authentication: { ... },
  defaultHttpClient: { clientKey: "fetch", targetKey: "js" },
  hiddenClients: ["unirest"],
  mcp: { name: "Billing MCP", url: "..." },
  pathRouting: { basePath: "/reference" },
  plugins: [...],
}))
```

The full option schema lives in the Scalar types package:

- [base configuration (themes, proxy and so on)](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/packages/types/src/api-reference/base-configuration.ts#L110-L129)
- [HTML rendering configuration (`pageTitle`, `cdn`)](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/packages/types/src/api-reference/html-rendering-configuration.ts#L8-L23)
- [source configuration (`url`, `content`)](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/packages/types/src/api-reference/source-configuration.ts#L8-L55)
- [complete API reference configuration](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/packages/types/src/api-reference/api-reference-configuration.ts#L22-L379)

### Config computed per request

Pass a function instead of an object; it receives the Hono context.

```typescript
app.get("/scalar", Scalar((c) => ({
  proxyUrl: c.env.ENVIRONMENT === "development" ? "https://proxy.scalar.com" : undefined,
  url: "/openapi.json",
})))
```

How it works ([`integrations/hono/src/scalar.ts`](https://github.com/scalar/scalar/blob/8bcf8bf52a0da667d44eeec08648e3b1da044f97/integrations/hono/src/scalar.ts#L75-L94)):
the middleware checks `typeof configOrResolver === "function"`; if so it awaits the function
with the context, otherwise it uses the object as is.

## 5. `@hono/swagger-ui`

### Import

```typescript
import { swaggerUI } from "@hono/swagger-ui"
```

The package exports its `middleware` under the name `swaggerUI`, together with a `SwaggerUI`
component ([`packages/swagger-ui/src/index.ts`](https://github.com/honojs/middleware/blob/eb443a2fbda674bbe12d3f30e96854bb0cad6232/packages/swagger-ui/src/index.ts#L93)).

### Where to mount it

- `/swagger`, explicit
- `/ui`, as in the official Hono examples
- `/docs`, generic

### Options

```typescript
app.get("/swagger", swaggerUI({
  title: "Swagger UI",  // page title
  url: "/openapi.json", // the spec URL (required)
  version: "latest",    // Swagger UI version loaded from the CDN
  // any regular Swagger UI option is accepted too: presets, plugins, urls, ...
}))
```

How it works ([`packages/swagger-ui/src/index.ts`](https://github.com/honojs/middleware/blob/eb443a2fbda674bbe12d3f30e96854bb0cad6232/packages/swagger-ui/src/index.ts#L8-L43)):
the options type is the original Swagger UI options merged with the dist options; the
middleware renders an HTML page through `c.html`, with the title falling back to `'SwaggerUI'`.

## 6. Running on Bun

### Entry point for `bun run`

Bun serves whatever the module exports by default, so the entry ends with the app itself:

```typescript
import { Hono } from "hono"

const app = new Hono()
app.get("/", (c) => c.text("billing is up"))

export default app
```

Source: [Hono on Bun](https://hono.dev/docs/getting-started/bun).

### Another port

Export an object with `port` and `fetch` instead (same docs page, "Change port number"):

```typescript
export default {
  fetch: app.fetch,
  port: 3000,
}
```

### `package.json` scripts

```json
{
  "scripts": {
    "build": "tsc --noEmit",
    "dev": "bun run --hot src/index.ts",
    "start": "bun run src/index.ts"
  }
}
```

## 7. OpenAPI version

`hono-openapi` emits **OpenAPI 3.1.0**. The value is **hardcoded** in the generator and **cannot
be configured** at run time: the generated document starts with `openapi: "3.1.0"` and is
checked with `satisfies OpenAPIV3_1.Document`
([`src/handler.ts`, line 120](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/handler.ts#L120)).

Need OpenAPI 3.0.x? Either post-process the generated spec or use the older `@hono/zod-openapi`.
This stack uses `hono-openapi` on purpose, so 3.1.0 is the only output to document.

## 8. Zod v3 or v4

| Aspect | Zod v3 | Zod v4 |
|---|---|---|
| Standard Schema | no | yes, natively |
| Extra package for `hono-openapi` | `zod-openapi@4` | none |
| Import | `import { z } from 'zod'` | `import { z } from 'zod'` (or `zod/v4` to be explicit) |

**Zod v3** needs the compatibility layer:

```bash
npm install zod-openapi@4
```

Metadata then comes from `zod-openapi`'s `.openapi()`, and component references from
`.meta({ ref: 'Name' })`. `resolver()` from `hono-openapi` keeps working, but the schema
conversion underneath depends on `zod-openapi@4`. The
[HonoHub Zod page](https://honohub.dev/docs/openapi/zod) states that Zod v3 users must install
`zod-openapi@4` for this to work.

**Zod v4** (the recommendation for 2026) needs nothing extra. `z.date()` turns into
`{ type: 'string', format: 'date-time' }` on its own: a Zod v4 override in
[`src/middlewares.ts`](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/middlewares.ts#L63-L71)
looks for schemas whose `_zod.def.type` is `"date"` and rewrites their JSON Schema type and
format.

## 9. Seen in the wild

[NamesMT/starter-monorepo](https://github.com/NamesMT/starter-monorepo/blob/main/apps/backend/src/openAPI.ts)
is a public monorepo starter that combines `hono-openapi` and `@scalar/hono-api-reference` in
`apps/backend/src/openAPI.ts`. It serves the spec at `/openapi/spec.json` and Scalar at
`/openapi/ui`, with the `deepSpace` theme. The same idea, as a helper that takes a prefix:

```typescript
import { Scalar } from "@scalar/hono-api-reference"
import type { Env, Hono } from "hono"
import { openAPIRouteHandler } from "hono-openapi"

export function mountApiDocs<E extends Env>(app: Hono<E>, prefix = "/openapi"): void {
  const specPath = `${prefix}/spec.json`
  app.get(specPath, openAPIRouteHandler(app, {
    documentation: {
      info: { description: "Billing backend", title: "billing-api", version: "1.0.0" },
    },
  }))
  app.get(`${prefix}/ui`, Scalar({ theme: "deepSpace", url: specPath }))
}
```

No public repository was found that uses all four packages (`hono`, `hono-openapi`, Scalar and
swagger-ui) in one file. The combination seen in practice is `hono-openapi` with Scalar; adding
swagger-ui is just one more mount on the same spec, as in the `app.ts` above.

## 10. Common mistakes

1. **`openAPISpecs` instead of `openAPIRouteHandler`.** Some guides (HONC, for one) still use
   `openAPISpecs`. That name is **not** exported any more; the right function is
   `openAPIRouteHandler` ([source](https://github.com/rhinobase/hono-openapi/blob/10f45a66ede3764b5e6065805fb60fd5df090466/src/index.ts#L1)).
2. **Importing `hono-openapi/zod`.** **No subpath exports exist.** Import from `hono-openapi`.
3. **Missing `@hono/standard-validator`.** It is a peer dependency of `hono-openapi`. npm 7 and
   later, pnpm and bun install it automatically. If validation errors show up, check that it is
   in `node_modules`.
4. **Reaching for `@hono/zod-openapi`, the OLD package.** This stack wants `hono-openapi`, the
   newer middleware-based Standard Schema package. Do not mix it up with `@hono/zod-openapi`,
   which wraps the `Hono` class as `OpenAPIHono`.
5. **A `spec` option for Swagger UI.** `@hono/swagger-ui` has **no** `spec` option for embedding
   the document. It only takes `url` (or `urls`) pointing at a spec endpoint. To embed a spec,
   use Scalar's `content` option.

## 11. From zero to running

```bash
# 1. project
mkdir billing-api && cd billing-api
bun init -y

# 2. runtime dependencies
bun add zod hono hono-openapi @hono/swagger-ui @scalar/hono-api-reference

# 3. TypeScript
bun add -d typescript @types/bun

# 4. create app.ts from section 2
# 5. start it
bun run --hot app.ts
```

Endpoints of the section 2 app once it is up:

| Route | What |
|---|---|
| `GET /health` | health check |
| `GET /invoices/summary?currency=USD` | documented route |
| `POST /invoices` | route with a validated JSON body |
| `GET /openapi.json` | raw OpenAPI 3.1.0 spec |
| `GET /scalar` | Scalar API reference UI |
| `GET /swagger` | Swagger UI |
