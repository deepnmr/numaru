# Error handling

Typed errors, exhaustive matching, the Result pattern and keeping context.

## Typed errors instead of bare strings

An error class carries structured fields, so the caller knows exactly what went wrong.

```typescript
class InvoiceNotFoundError extends Error {
  readonly name = "InvoiceNotFoundError"
  constructor(readonly invoiceId: InvoiceId) {
    super(`no invoice ${invoiceId}`)
  }
}

class CreditLimitError extends Error {
  readonly name = "CreditLimitError"
  constructor(
    readonly customer: CustomerId,
    readonly limitCents: number,
  ) {
    super(`customer ${customer} is over the limit of ${limitCents}`)
  }
}
```

```typescript
// BAD: only a message, nothing to branch on
throw new Error("invoice not found")
throw new Error("over credit limit")

// GOOD
throw new InvoiceNotFoundError(invoiceId)
throw new CreditLimitError(customer, 50_000)
```

Always set `readonly name` yourself. `instanceof` keeps working after minification, but
`error.name` is the more dependable field for logs and serialization.

## Result: expected failures without throwing

When a failure is **expected** (missing record, failed validation), return a discriminated union
rather than throwing.

```typescript
type Result<T, E = Error> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E }

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value })
const err = <E>(error: E): Result<never, E> => ({ ok: false, error })
```

### In use

```typescript
type PayError =
  | { readonly kind: "unknown_invoice"; readonly id: InvoiceId }
  | { readonly kind: "already_paid"; readonly paidOn: string }

function settle(id: InvoiceId): Result<Receipt, PayError> {
  const invoice = ledger.lookup(id)
  if (!invoice) return err({ kind: "unknown_invoice", id })
  if (invoice.paidOn) return err({ kind: "already_paid", paidOn: invoice.paidOn })
  return ok(ledger.markPaid(invoice))
}

// the caller has to deal with both branches
const outcome = settle(invoiceId)
if (!outcome.ok) {
  switch (outcome.error.kind) {
    case "already_paid":
      log.info(`paid on ${outcome.error.paidOn}`)
      break
    case "unknown_invoice":
      log.warn(`no such invoice: ${outcome.error.id}`)
      break
    default:
      assertNever(outcome.error)
  }
  return
}
const receipt = outcome.value  // narrowed to Receipt
```

### Result or throw?

**Rule of thumb:** if the caller is one or two levels away and MUST handle the failure, return a
Result. If the failure should travel up many layers, throw.

| Situation | Pattern | Reason |
|---|---|---|
| Repository to service, caller handles it | Result | the caller is right there and must handle both paths |
| Parsing input at the boundary | throw (Zod throws) | it travels up to the HTTP handler |
| Infrastructure failure (network, OOM) | throw | nothing local can fix it |
| Service to service, deep inside | throw a typed Error subclass | Result plumbing through many layers costs more than it gives |
| HTTP handler to response | catch and convert to a response | boundary code catches and translates |

**Trade-off:** Result is the safest choice because the compiler forces handling, but it turns
into boilerplate when every link of a chain has to test `.ok`. When the failure would pass
unchanged through 3 or more layers, throw a typed Error subclass instead.

### Library or hand-rolled?

Write it yourself with the `Result`, `ok` and `err` above; it is about 10 lines. Libraries such
as `neverthrow` add chaining (`.map`, `.andThen`). Take one only if you really chain results
often.

## `cause`: keep the chain

Pass the original error as `cause` so its stack survives when you wrap it.

```typescript
try {
  await ledger.write(entry)
} catch (error) {
  throw new LedgerWriteError("could not write ledger entry", { cause: error })
}
```

The original is reachable as `error.cause` and appears in stack traces.

## Translating errors at the boundary

The HTTP layer catches and maps:

```typescript
app.onError((error, c) => {
  if (error instanceof CreditLimitError) {
    return c.json({ error: error.message }, 403)
  }
  if (error instanceof InvoiceNotFoundError) {
    return c.json({ error: error.message }, 404)
  }
  console.error("unhandled:", error)
  return c.json({ error: "internal server error" }, 500)
})
```

## Async patterns

```typescript
// Promise.allSettled: some failures are acceptable
const settled = await Promise.allSettled(invoiceUrls.map((u) => api.get(u)))
const pages = settled
  .filter((s): s is PromiseFulfilledResult<Response> => s.status === "fulfilled")
  .map((s) => s.value)

// AbortSignal: cancel after a deadline
function getWithDeadline(url: string, ms: number): Promise<Response> {
  return api.get(url, { signal: AbortSignal.timeout(ms) })
}
```

(`api` stands for the project's HTTP client, `ky` by default; production code never uses bare
`fetch()`, see `references/typescript/README.md`.)

## Further reading

- MDN, [Error cause](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/cause)
- MDN, [Promise.allSettled](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/allSettled)
