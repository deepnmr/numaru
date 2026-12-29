// Models the person added to the engine through its models file. A built-in profile may end up on one of them.
import { join } from "node:path";
import { isRecord, readJsonFile } from "../core/private-files.ts";

/** A provider the person declared in the models file of the engine, with the ids of the models it declares. */
export interface Declared {
  provider: string;
  ids: readonly string[];
}

/** Providers of the engine's models file that declare models of their own, in the order of the file. */
export function declaredModels(agentDir: string): Declared[] {
  let parsed: unknown;
  try {
    parsed = readJsonFile(join(agentDir, "models.json"));
  } catch {
    // A file that cannot be read declares nothing; the engine says what is wrong with it.
    return [];
  }
  const providers = isRecord(parsed) && isRecord(parsed.providers) ? parsed.providers : {};
  return Object.entries(providers).flatMap(([provider, entry]) => {
    const ids = isRecord(entry) && Array.isArray(entry.models) ? entry.models.flatMap((model: unknown) => (isRecord(model) && typeof model.id === "string" && model.id !== "" ? [model.id] : [])) : [];
    return ids.length > 0 ? [{ provider, ids }] : [];
  });
}
