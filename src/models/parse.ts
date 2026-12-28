import type { ModelRef } from "../contract.ts";

export function parseModel(value: unknown): ModelRef | undefined {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_.-]+\/[^\s/][^\s]*$/.test(value)
  )
    return undefined;
  const slash = value.indexOf("/");
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}
