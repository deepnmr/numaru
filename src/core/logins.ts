import { join } from "node:path";
import { isRecord, readJsonFile } from "./private-files.ts";

/**
 * What the engine has stored for one provider after `/login`. Read when it is needed and never kept, logged or put
 * into a message: the engine renews a login while a session runs.
 */
export function storedLogin(agentDir: string, provider: string): Record<string, unknown> | undefined {
  try {
    const stored = readJsonFile(join(agentDir, "auth.json"));
    const entry = isRecord(stored) && Object.hasOwn(stored, provider) ? stored[provider] : undefined;
    return isRecord(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}
