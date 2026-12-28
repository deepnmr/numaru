# Type patterns

Ways to make the TypeScript compiler catch bugs before anything runs.

## Branded types: primitives that must not mix

Two values share a runtime type but mean different things. A brand stops the compiler from
accepting one where the other is expected.

```typescript
declare const tag: unique symbol
type Brand<T, B extends string> = T & { readonly [tag]: B }

type InvoiceId = Brand<string, "InvoiceId">
type CustomerId = Brand<string, "CustomerId">
type Cents = Brand<number, "Cents">
type Minutes = Brand<number, "Minutes">

// The cast sits inside the constructor of the brand.
function InvoiceId(raw: string): InvoiceId { return raw as InvoiceId }
function CustomerId(raw: string): CustomerId { return raw as CustomerId }

function loadInvoice(id: InvoiceId): Invoice { ... }

loadInvoice(InvoiceId("inv-7"))   // compiles
loadInvoice(CustomerId("inv-7"))  // error: a CustomerId is not an InvoiceId
loadInvoice("inv-7")              // error: a plain string is not an InvoiceId
```

At a boundary, prefer letting Zod apply the brand:

```typescript
import { z } from "zod"

const InvoiceIdSchema = z.string().uuid().brand("InvoiceId")
type InvoiceId = z.infer<typeof InvoiceIdSchema>
```

**Reach for it with** IDs, indices and units of measure: any pair where a swap is a bug.

## `as const`: literal types taken from values

`as const` pins a value to the narrowest type it can have. It is what makes TypeScript without
`enum` work.

```typescript
const CHANNELS = ["email", "sms", "push"] as const
type Channel = (typeof CHANNELS)[number]  // "email" | "sms" | "push"

const PRIORITY = {
  LOW: 1,
  NORMAL: 5,
  URGENT: 9,
} as const
type Priority = (typeof PRIORITY)[keyof typeof PRIORITY]  // 1 | 5 | 9
```

**Reach for it with** a fixed set of constants; it replaces `enum` completely.
**Skip it when** the set is open or defined by users.

## `satisfies`: check a value without widening it

`satisfies` checks a value against a type but keeps the value's own, narrower type.

```typescript
type Settings = Record<string, string | number>

// BAD: the annotation widens every field to string | number
const settings: Settings = { endpoint: "https://billing.example.com", retries: 3 }
settings.endpoint  // string | number, the precise type is gone

// GOOD: checked against Settings, precise types kept
const settings = {
  retries: 3,
  endpoint: "https://billing.example.com",
} satisfies Settings
settings.endpoint  // string
settings.retries   // number
```

**Reach for it when** a value must be validated against a type and still keep its narrow type.

## Discriminated unions: algebraic data types

Give every outcome its own type so callers have to handle each one.

```typescript
type LoadInvoiceResult =
  | { readonly kind: "loaded"; readonly invoice: Invoice }
  | { readonly kind: "missing"; readonly id: InvoiceId }
  | { readonly kind: "locked"; readonly by: string }
```

The shared literal field (`kind`, or `type`, `status`, `_tag`) is the discriminant, and the
compiler narrows on it by itself.

## Exhaustive switch with `assertNever`

Each `switch` over a discriminated union ends in a `default` that calls `assertNever`.

```typescript
function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`)
}

function describe(result: LoadInvoiceResult): string {
  switch (result.kind) {
    case "missing":
      return `Invoice ${result.id} does not exist`
    case "loaded":
      return result.invoice.number
    case "locked":
      return `Locked by ${result.by}`
    default:
      return assertNever(result)
  }
}
```

When someone adds a variant to `LoadInvoiceResult`, the `assertNever` call stops compiling until
the new case is handled.

## Narrowing: the compiler follows your checks

`typeof`, `instanceof`, `in`, equality tests and discriminants all narrow a type.

```typescript
function render(amount: number | string | undefined): string {
  if (amount === undefined) return "-"
  // here: number | string

  if (typeof amount === "number") return amount.toFixed(2)
  // here: string

  return amount.trim()
}
```

### Your own type guards

```typescript
function isPresent<T>(value: T | null | undefined): value is T {
  return value != null
}

const totals = [12, undefined, 40, null, 7]
const known = totals.filter(isPresent)  // number[]
```

## `import type`: keep types apart from values

Type-only imports always use `import type`; `verbatimModuleSyntax` enforces it.

```typescript
import { issueInvoice } from "./billing"            // stays in the emitted JS
import type { Invoice, Settings } from "./models"   // removed at run time
```

When one import mixes both:

```typescript
import { issueInvoice, type Invoice } from "./billing"
```

## Utility types at a glance

| Goal | Type |
|---|---|
| Every property readonly | `Readonly<T>` |
| Every property optional | `Partial<T>` |
| Every property required | `Required<T>` |
| Keep some properties | `Pick<T, "a" \| "b">` |
| Drop some properties | `Omit<T, "a" \| "b">` |
| Key-value map | `Record<K, V>` |
| Members of a union that match | `Extract<T, U>` |
| Members of a union that do not match | `Exclude<T, U>` |
| A function's return type | `ReturnType<typeof fn>` |
| A function's parameter types | `Parameters<typeof fn>` |
| Unwrap a promise | `Awaited<Promise<T>>` gives `T` |

## Further reading

- TypeScript Handbook, [Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)
- TypeScript Handbook, [Template Literal Types](https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html)
- Total TypeScript, [as const](https://www.totaltypescript.com/as-const)
