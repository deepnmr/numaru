import { spawn } from "node:child_process";
import { join } from "node:path";
import {
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import { syncIsDue, syncOpencodex, type ExportRunner } from "../models/sync.ts";
import { parseModel } from "../models/parse.ts";
import { childEnvironment } from "../core/child-environment.ts";
import { signalGroup } from "../core/process.ts";

export const runExport: ExportRunner = (command, args) =>
  new Promise((resolve) => {
    const env = childEnvironment();
    if (command === "ocx" && process.env.OPENCODEX_HOME)
      env.OPENCODEX_HOME = process.env.OPENCODEX_HOME;
    const child = spawn(command, args, {
      env,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    const stop = () => {
      if (child.pid !== undefined) {
        try {
          signalGroup(child.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
      child.stdout.destroy();
      resolve({ code: 1, stdout: "" });
    };
    const timeout = setTimeout(stop, 15_000);
    child.stdout.on("data", (data: Buffer) => {
      if (Buffer.byteLength(stdout) + data.length > 4 * 1024 * 1024) {
        clearTimeout(timeout);
        stop();
        return;
      }
      stdout += data.toString();
    });
    child.on("error", () => {
      clearTimeout(timeout);
      resolve({ code: 127, stdout: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ code: code ?? 1, stdout });
    });
  });

export function modelSettings(agentDir: string): Record<string, unknown> {
  const settings = readJsonFile(
    join(agentDir, "layer-data/numaru/settings.json"),
  );
  return isRecord(settings) && isRecord(settings.models) ? settings.models : {};
}

/** True when this home was set up to take its models from opencodex. */
function usesOpencodex(agentDir: string, sync: Record<string, unknown>) {
  if (sync.auto === true || typeof sync.command === "string") return true;
  const settings = readJsonFile(join(agentDir, "settings.json"));
  if (isRecord(settings) && settings.defaultProvider === "opencodex")
    return true;
  const models = readJsonFile(join(agentDir, "models.json"));
  return (
    isRecord(models) &&
    isRecord(models.providers) &&
    models.providers.opencodex !== undefined
  );
}

export async function autoSync(
  agentDir: string,
  run = runExport,
  automatic = true,
  now = Date.now(),
) {
  const settings = modelSettings(agentDir);
  const sync = isRecord(settings.sync) ? settings.sync : {};
  const hours = typeof sync.maxAgeHours === "number" ? sync.maxAgeHours : 12;
  const command = typeof sync.command === "string" ? sync.command : "ocx";
  if (automatic && command !== "ocx")
    return {
      status: "failed" as const,
      reason:
        "Custom model exporters require an explicit nmr models sync command.",
    };
  if (
    automatic &&
    (sync.auto === false || !syncIsDue({ agentDir, maxAgeHours: hours, now }))
  ) {
    const stamp = readJsonFile(join(agentDir, ".models-sync.json"));
    const lastSync =
      isRecord(stamp) && typeof stamp.syncedAt === "number"
        ? stamp.syncedAt
        : now;
    writePrivateFile(
      join(agentDir, ".models-sync-next"),
      `${Math.floor((sync.auto === false ? now + 60_000 : lastSync + hours * 3_600_000) / 1000)}\n`,
    );
    return { status: "skipped" as const };
  }
  const result = await syncOpencodex({
    agentDir,
    run,
    command,
    approvedHosts: Array.isArray(sync.approvedHosts)
      ? sync.approvedHosts.filter(
          (host): host is string => typeof host === "string",
        )
      : [],
  });
  // Not having opencodex is normal for a new user; only a home that relies on it is told.
  if (
    automatic &&
    result.status === "skipped" &&
    !usesOpencodex(agentDir, sync)
  )
    return { status: "skipped" as const };
  if (result.status === "synced" || result.status === "unchanged")
    writePrivateFile(
      join(agentDir, ".models-sync-next"),
      `${Math.floor((now + hours * 3_600_000) / 1000)}\n`,
    );
  return result;
}

export function setDefaultModel(
  agentDir: string,
  value: string,
  force = false,
): { changed: boolean; model: string } {
  const wanted = parseModel(value);
  if (!wanted) throw new Error("Expected provider/id.");
  const path = join(agentDir, "settings.json");
  const stored = readJsonFile(path) ?? {};
  if (!isRecord(stored)) throw new Error(`${path}: expected an object`);
  if (
    !force &&
    (stored.defaultProvider !== undefined || stored.defaultModel !== undefined)
  )
    return {
      changed: false,
      model: `${String(stored.defaultProvider ?? "")}/${String(stored.defaultModel ?? "")}`,
    };
  writePrivateFile(
    path,
    JSON.stringify(
      { ...stored, defaultProvider: wanted.provider, defaultModel: wanted.id },
      null,
      2,
    ) + "\n",
  );
  return { changed: true, model: value };
}
