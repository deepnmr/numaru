# Data modeling

Which construct fits which data, how to lay data out, and why readonly is the default.

## Decision flow

Ask the questions in this order and stop at the first yes.

```
1. A fixed set of named constants?           -> as const object + literal union type
2. Only a brand on a primitive (string, number)? -> branded type
3. An interface or contract?                  -> interface (TS types are structural by default)
4. Crossing a trust boundary (user input, API, file)? -> Zod schema + z.infer<typeof schema>
5. A union of possible outcomes?              -> discriminated union with a kind/type field
6. Structured data with named fields?         -> type alias with readonly properties
7. None of the above                          -> you most likely need no new type
```

## The constructs

### `type` alias: data inside the code base

The default for structured internal data. It costs nothing at run time.

```typescript
type Invoice = {
  readonly id: InvoiceId
  readonly customer: CustomerId
  readonly totalCents: number
}

type Money = {
  readonly amount: number
  readonly currency: string
}
```

Every property is `readonly`; mutation is allowed only when it is the stated purpose.

### `interface`: contracts and extension

Use it when you need `extends` or declaration merging.

```typescript
interface Store<T> {
  load(id: string): Promise<T | null>
  persist(item: T): Promise<void>
}

interface InvoiceStore extends Store<Invoice> {
  byCustomer(customer: CustomerId): Promise<readonly Invoice[]>
}
```

### `type` or `interface`?

| Pick | For |
|---|---|
| `type` | unions, intersections, mapped and utility types, internal data shapes |
| `interface` | contracts that something `implements` or `extends`, or where declaration merging is needed |
| **Default** | **`type`, unless there is a concrete reason for `interface`** |

### Zod schema: guard of the trust boundary

Use it where data enters the system. It validates at run time and gives the type at compile
time.

```typescript
import { z } from "zod"

const NewInvoiceSchema = z.object({
  customerEmail: z.string().email(),
  lines: z.number().int().min(1),
  memo: z.string().min(1),
})
type NewInvoice = z.infer<typeof NewInvoiceSchema>

const InvoiceViewSchema = z.object({
  id: z.string().uuid(),
  memo: z.string(),
  customerEmail: z.string(),
})
type InvoiceView = z.infer<typeof InvoiceViewSchema>
```

**Single rule:** data that crosses a trust boundary goes through Zod; everything else is a plain
type or interface. Never use Zod on data that stays internal: the run-time check and the
coupling to Zod buy nothing there.

### `as const`: fixed constants

This replaces `enum` entirely: type-safe, tree-shakeable, zero run-time overhead.

```typescript
const CURRENCIES = ["EUR", "USD", "JPY"] as const
type Currency = (typeof CURRENCIES)[number]

const INVOICE_STATE = {
  DRAFT: "draft",
  SENT: "sent",
  PAID: "paid",
} as const
type InvoiceState = (typeof INVOICE_STATE)[keyof typeof INVOICE_STATE]
```

### Discriminated union: several outcomes

```typescript
type PayResult =
  | { readonly kind: "paid"; readonly receipt: Receipt }
  | { readonly kind: "declined"; readonly code: string }
  | { readonly kind: "unknown_invoice"; readonly id: InvoiceId }
```

Every variant carries the `kind` discriminant, and `switch (result.kind)` narrows on it.

## Lookup table

| Case | Construct |
|---|---|
| User input, API request or response | Zod schema + `z.infer` |
| Value object that stays internal | `type`, all fields `readonly` |
| Function with several outcomes | discriminated union |
| Contract that classes implement | `interface` |
| Fixed set of constants | `as const` + literal union |
| Distinct primitive (InvoiceId vs CustomerId) | branded type |
| Dict shape or key-value map | `Record<K, V>` or an index signature |

## Readonly unless stated otherwise

Each property is `readonly` unless mutating it is the documented purpose.

```typescript
// the default
type BillingSettings = {
  readonly gatewayUrl: string
  readonly retries: number
}

// arrays as well
function openInvoices(): readonly Invoice[] { ... }

// wrapping a type that already exists
type FrozenInvoice = Readonly<Invoice>
type FrozenSettings = Readonly<BillingSettings>
```

The rare mutable type says why it is mutable:

```typescript
/** Running tally for a batch import; it exists to be incremented. */
type ImportTally = {
  imported: number  // mutable on purpose
}
```

## Parse, don't validate

Check once, at the boundary. Past the boundary, the type itself is the proof that the value is
valid.

```typescript
// BAD: checks, then keeps passing the raw string around
function mailReceipt(address: string): void {
  if (!address.includes("@")) throw new Error("bad address")
  // downstream code still sees a bare string
}

// GOOD: turn the input into a typed value at the edge
const EmailSchema = z.string().email().brand("Email")
type Email = z.infer<typeof EmailSchema>

function mailReceipt(address: Email): void { ... }

// at the boundary
const address = EmailSchema.parse(untrusted)  // an Email, or it throws
mailReceipt(address)                           // no second check needed
```

## Further reading

- TypeScript Handbook, [Object Types](https://www.typescriptlang.org/docs/handbook/2/objects.html)
- [Zod documentation](https://zod.dev)
- Total TypeScript, [Type vs Interface](https://www.totaltypescript.com/type-vs-interface-which-should-you-use)
