import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Api, Context } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";

const entryType = "numaru:read-files";

export function target(cwd: string, input: string, setting = false): string | undefined {
  let path = input.startsWith("file://") ? resolve(fileURLToPath(input)) :
    input.startsWith("~/") || (process.platform === "win32" && input.startsWith("~\\"))
      ? resolve(homedir(), input.slice(2)) : resolve(cwd, input);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = resolve(realpathSync(path), ...tail);
      return setting && (process.platform === "darwin" || process.platform === "win32")
        ? real.normalize("NFC").toLowerCase() : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!setting) return undefined;
      // A new settings file may be below a symlinked existing directory.
      if (dirname(path) === path) throw error;
      tail.unshift(basename(path));
      path = dirname(path);
    }
  }
}

/** Only a successful read grants access. The call carries the path, its result carries success. */
export function readBeforeEdit(api: Api, enabled: () => boolean) {
  const pending = new Map<string, string>();
  const read = new Set<string>();
  let sessionId: string | undefined;
  let loaded = false;
  function restore({ session }: Context) {
    const id = session.id();
    if (loaded && id === sessionId) return;
    pending.clear();
    read.clear();
    sessionId = id;
    for (const { data } of session.entries.list(entryType)) {
      if (isRecord(data) && typeof data.path === "string") read.add(data.path);
    }
    loaded = true;
  }
  api.on("session_start", () => {
    loaded = false;
  });
  api.on("tool_call", ({ toolName, toolCallId, input }, ctx) => {
    if (
      !["read", "edit", "write"].includes(toolName) ||
      typeof input.path !== "string"
    )
      return;
    restore(ctx);
    const reading = toolName === "read";
    if (reading) pending.delete(toolCallId);
    else if (!enabled()) return;
    let path: string | undefined;
    try {
      path = target(ctx.cwd, input.path);
    } catch {
      if (!reading)
        return {
          block: true,
          reason: "Cannot resolve this file. Read it first.",
        };
      return;
    }
    if (path === undefined) return;
    if (reading) {
      pending.set(toolCallId, path);
      return;
    }
    if (!read.has(path))
      return {
        block: true,
        reason: "Read this file first with the read tool before changing it.",
      };
  });
  api.on("tool_result", ({ toolName, toolCallId, isError }, ctx) => {
    if (toolName !== "read") return;
    restore(ctx);
    const path = pending.get(toolCallId);
    pending.delete(toolCallId);
    if (!path || isError || read.has(path)) return;
    read.add(path);
    ctx.session.entries.append(entryType, { path });
  });
}
