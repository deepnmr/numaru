import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import { holdsSecret } from "../core/secrets.ts";

export type SyncResult = {
  status: "synced" | "unchanged" | "skipped" | "failed";
  reason?: string;
};
export type ExportRunner = (
  command: string,
  args: string[],
) => Promise<{ code: number; stdout: string }>;
const stampName = ".models-sync.json";

const providerKeys = new Set([
  "baseUrl",
  "apiKey",
  "api",
  "headers",
  "models",
  "compat",
  "authHeader",
]);
const modelKeys = new Set([
  "id",
  "name",
  "api",
  "headers",
  "baseUrl",
  "apiKey",
  "contextWindow",
  "maxTokens",
  "reasoning",
  "input",
  "cost",
  "compat",
  "thinkingLevelMap",
]);
function validHeaders(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      Object.entries(value).every(
        ([name, header]) =>
          /^[a-zA-Z0-9-]{1,128}$/.test(name) &&
          !/^(authorization|proxy-authorization|cookie|host)$/i.test(name) &&
          typeof header === "string" &&
          header.length <= 4096 &&
          !/[\r\n$]/.test(header) &&
          !header.startsWith("!") &&
          !/^[A-Z_][A-Z0-9_]*$/.test(header),
      ))
  );
}
function validEndpoint(
  baseUrl: unknown,
  apiKey: unknown,
  approvedHosts: readonly string[],
): boolean {
  if (typeof baseUrl !== "string" || typeof apiKey !== "string") return false;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (!loopback &&
      (url.protocol !== "https:" || !approvedHosts.includes(url.origin)))
  )
    return false;
  if (!["http:", "https:"].includes(url.protocol)) return false;
  const envReference =
    /^(?:\$\{OPENCODEX_[A-Z0-9_]+\}|OPENCODEX_[A-Z0-9_]+)$/.test(apiKey);
  return (
    envReference ||
    (loopback &&
      /^(?:opencodex|ocx|local|loopback|not-a-real)[a-z0-9_-]*$/i.test(apiKey))
  );
}

function validExport(
  value: unknown,
  approvedHosts: readonly string[],
): value is { providers: { opencodex: Record<string, unknown> } } {
  if (!isRecord(value) || !isRecord(value.providers)) return false;
  if (
    Object.keys(value).some((key) => key !== "providers") ||
    Object.keys(value.providers).join() !== "opencodex"
  )
    return false;
  const provider = value.providers.opencodex;
  if (
    !isRecord(provider) ||
    typeof provider.baseUrl !== "string" ||
    typeof provider.apiKey !== "string"
  )
    return false;
  if (Object.keys(provider).some((key) => !providerKeys.has(key))) return false;
  if (!Array.isArray(provider.models) || provider.models.length === 0)
    return false;
  if (provider.api !== undefined && typeof provider.api !== "string")
    return false;
  if (
    !validHeaders(provider.headers) ||
    !validEndpoint(provider.baseUrl, provider.apiKey, approvedHosts)
  )
    return false;
  return provider.models.every((model: unknown) => {
    if (
      !isRecord(model) ||
      typeof model.id !== "string" ||
      model.id.trim() === ""
    )
      return false;
    if (
      Object.keys(model).some((key) => !modelKeys.has(key)) ||
      !validHeaders(model.headers)
    )
      return false;
    if (
      !validEndpoint(
        model.baseUrl ?? provider.baseUrl,
        model.apiKey ?? provider.apiKey,
        approvedHosts,
      )
    )
      return false;
    for (const key of ["name", "api"])
      if (model[key] !== undefined && typeof model[key] !== "string")
        return false;
    for (const key of ["contextWindow", "maxTokens"]) {
      const limit = model[key];
      if (
        limit !== undefined &&
        (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0)
      )
        return false;
    }
    return true;
  });
}

export async function syncOpencodex({
  agentDir,
  run,
  command = "ocx",
  approvedHosts = [],
}: {
  agentDir: string;
  run: ExportRunner;
  command?: string;
  approvedHosts?: readonly string[];
}): Promise<SyncResult> {
  let result: { code: number; stdout: string };
  try {
    result = await run(command, ["export", "--client", "pi", "--json"]);
  } catch (error) {
    return {
      status:
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "skipped"
          : "failed",
      reason:
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "Model export command is unavailable."
          : "Model export failed.",
    };
  }
  if (result.code !== 0)
    return {
      status: result.code === 127 ? "skipped" : "failed",
      reason:
        result.code === 127
          ? "Model export command is unavailable."
          : "Model export failed.",
    };
  try {
    const document: unknown = JSON.parse(result.stdout);
    if (holdsSecret(result.stdout) || !validExport(document, approvedHosts))
      return {
        status: "failed",
        reason: "Invalid or secret-bearing model export.",
      };
    const path = join(agentDir, "models.json");
    const stored = readJsonFile(path) ?? {};
    if (
      !isRecord(stored) ||
      (stored.providers !== undefined && !isRecord(stored.providers))
    )
      return { status: "failed", reason: "Invalid models.json." };
    const providers = isRecord(stored.providers) ? stored.providers : {};
    const unchanged = isDeepStrictEqual(
      providers.opencodex,
      document.providers.opencodex,
    );
    if (!unchanged)
      writePrivateFile(
        path,
        `${JSON.stringify({ ...stored, providers: { ...providers, opencodex: document.providers.opencodex } }, null, 2)}\n`,
      );
    else chmodSync(path, 0o600);
    writePrivateFile(
      join(agentDir, stampName),
      `${JSON.stringify({ syncedAt: Date.now() })}\n`,
    );
    return { status: unchanged ? "unchanged" : "synced" };
  } catch {
    return {
      status: "failed",
      reason: "Could not read or write model configuration.",
    };
  }
}

export function syncIsDue({
  agentDir,
  maxAgeHours,
  now = Date.now(),
}: {
  agentDir: string;
  maxAgeHours: number;
  now?: number;
}): boolean {
  if (!existsSync(join(agentDir, "models.json"))) return true;
  try {
    const stamp = readJsonFile(join(agentDir, stampName));
    return (
      !isRecord(stamp) ||
      typeof stamp.syncedAt !== "number" ||
      stamp.syncedAt > now ||
      now - stamp.syncedAt >= maxAgeHours * 3_600_000
    );
  } catch {
    return true;
  }
}
