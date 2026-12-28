// Who holds a session or a message, as it is written into the store.
import { isRecord } from "../core/private-files.ts";

export interface Holder {
  pid: number;
  /** Start time of the process, or null when the system does not tell. */
  started: string | null;
  instance: string;
}

export function readHolder(value: string | null): Holder | undefined {
  if (value === null) return undefined;
  const parsed: unknown = JSON.parse(value);
  return isRecord(parsed) && typeof parsed.pid === "number" ? (parsed as unknown as Holder) : undefined;
}
