import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chmodSync } from "node:fs";
import {
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import { parseEntry } from "./parse.ts";

export function applyMainFallback({
  agentDir,
  list,
}: {
  agentDir: string;
  list: readonly string[];
}): void {
  const fallbackModels = list.map((value) => {
    const model = parseEntry(value);
    if (model === undefined) throw new Error(`Invalid model: ${value}`);
    return { provider: model.provider, id: model.id };
  });
  const path = join(agentDir, "engine.json");
  const stored = readJsonFile(path) ?? {};
  if (!isRecord(stored)) throw new Error("engine.json must hold an object");
  if (isDeepStrictEqual(stored.fallbackModels, fallbackModels)) {
    chmodSync(path, 0o600);
    return;
  }
  writePrivateFile(
    path,
    `${JSON.stringify({ ...stored, fallbackModels }, null, 2)}\n`,
  );
}
