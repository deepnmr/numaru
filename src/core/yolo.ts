import type { Api } from "../contract.ts";

/** Explicit process flag only: never restore a convenience approval from disk. */
export function yolo(api: Api): boolean {
  return api.getFlag("yolo") === true;
}
