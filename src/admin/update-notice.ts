import { request } from "node:http";
import { request as secureRequest } from "node:https";
import { join } from "node:path";
import type { Api, Context, Shared } from "../contract.ts";
import {
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";

export interface UpdateStamp {
  checkedAt: string;
  failure?: string;
  /** Asked, and no answer yet. A run that was stopped while it waited has asked for the day all the same. */
  waiting?: true;
  /** What the registry answered, and the version that was told; an answer that came while the run closed is told by the next. */
  latest?: string;
  told?: string;
}
export function updateStamp(root: string): UpdateStamp | undefined {
  const value = readJsonFile(join(root, "update-check.json"));
  return isRecord(value) && typeof value.checkedAt === "string"
    ? (value as unknown as UpdateStamp)
    : undefined;
}

/** Semver precedence ignores build metadata and compares numeric prerelease identifiers numerically. */
export function newer(candidate: string, installed: string): boolean {
  const parse = (value: string) =>
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      value,
    );
  const a = parse(candidate),
    b = parse(installed);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    if (BigInt(a[i]!) !== BigInt(b[i]!)) return BigInt(a[i]!) > BigInt(b[i]!);
  }
  if (a[4] === b[4]) return false;
  if (a[4] === undefined) return true;
  if (b[4] === undefined) return false;
  const ap = a[4].split("."),
    bp = b[4].split(".");
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const x = ap[i],
      y = bp[i];
    if (x === undefined) return false;
    if (y === undefined) return true;
    if (x === y) continue;
    const xn = /^\d+$/.test(x),
      yn = /^\d+$/.test(y);
    return xn && yn ? BigInt(x) > BigInt(y) : xn !== yn ? !xn : x > y;
  }
  return false;
}

function latest(registry: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const url = new URL(`${registry.replace(/\/$/, "")}/numaru/latest`);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["http:", "https:"].includes(url.protocol) ||
      (url.protocol === "http:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    ) {
      reject(new Error("invalid admin.registry URL"));
      return;
    }
    const req = (url.protocol === "https:" ? secureRequest : request)(
      url,
      {
        method: "GET",
        headers: { accept: "application/json", "user-agent": "numaru" },
        signal: AbortSignal.timeout(3000),
      },
      (response) => {
        let data = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          data += chunk;
          if (data.length > 65536)
            req.destroy(new Error("registry response too large"));
        });
        response.on("error", reject);
        response.on("end", () => {
          if (response.statusCode !== 200) {
            reject(new Error(`registry HTTP ${response.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(data) as unknown);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const notice = (version: string) => `numaru ${version} is available. Update: npx numaru@latest. With a bundle file: nmr upgrade --from <bundle.tgz>.`;

/**
 * Asks the registry at most once a day. The answer is kept in the stamp: the run that asked tells it, or, when it closed
 * first, the next run does without asking again. The promise settles when the answer is kept; a closing run waits for it.
 */
export function startUpdateCheck(
  api: Api,
  shared: Shared,
  context: Context,
  open: () => boolean = () => true,
): Promise<void> | undefined {
  const settings = shared.settings<{ updateCheck: boolean; registry: string }>(
    "admin",
  );
  if (!context.ui.hasUI || !settings.updateCheck) return undefined;
  const path = join(shared.configRoot(), "update-check.json");
  const tell = (version: string) => {
    const message = notice(version);
    context.ui.notify(message);
    api.emit("update_notice", { version, message });
  };
  let previous: UpdateStamp | undefined;
  try {
    previous = updateStamp(shared.configRoot());
  } catch {
    /* A malformed stamp is replaced. */
  }
  const now = new Date();
  const age = previous ? now.getTime() - Date.parse(previous.checkedAt) : NaN;
  if (previous && age >= 0 && age < 86_400_000) {
    const known = previous.latest;
    if (typeof known === "string" && known !== previous.told && newer(known, api.layer.version)) {
      tell(known);
      try {
        writePrivateFile(path, JSON.stringify({ ...previous, told: known }));
      } catch {
        /* Told again by the next run. */
      }
    }
    return undefined;
  }
  const checkedAt = now.toISOString();
  try {
    writePrivateFile(path, JSON.stringify({ checkedAt, waiting: true }));
  } catch {
    return undefined;
  }
  return latest(settings.registry)
    .then((value) => {
      if (
        !isRecord(value) ||
        typeof value.version !== "string" ||
        value.version.length > 64
      )
        throw new Error("registry returned no version");
      const told = open() && newer(value.version, api.layer.version);
      if (told) tell(value.version);
      writePrivateFile(path, JSON.stringify({ checkedAt, latest: value.version, ...(told ? { told: value.version } : {}) }));
      api.emit("update_checked", { checkedAt });
    })
    .catch((error: unknown) => {
      const failure = error instanceof Error ? error.message : String(error);
      try {
        writePrivateFile(path, JSON.stringify({ checkedAt, failure }));
      } catch {
        /* Cannot record on a read-only config. */
      }
      api.emit("update_checked", { checkedAt, failure });
    });
}
