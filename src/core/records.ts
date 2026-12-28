import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { isRecord } from "./private-files.ts";

/** Calls back for every JSON object line of a stream. Only a line feed ends a line; other lines are skipped. */
export function onRecords(stream: Readable, handle: (record: Record<string, unknown>) => void): void {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    buffer += decoder.write(chunk);
    let from = 0;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n", from)) {
      const raw = buffer.slice(from, at);
      from = at + 1;
      let record: unknown;
      try {
        record = JSON.parse(raw);
      } catch {
        continue;
      }
      if (isRecord(record)) handle(record);
    }
    buffer = buffer.slice(from);
  });
}
