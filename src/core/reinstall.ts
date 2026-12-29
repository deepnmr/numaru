// What to tell when a part of numaru cannot be loaded. Nothing remembers the failure, so the next try loads again.

/** Set by a launcher that knows the exact command that installed numaru. */
export const reinstallVariable = "NUMARU_REINSTALL_COMMAND";

/** How to put back a part of numaru that is missing. */
export function reinstallStep(env: NodeJS.ProcessEnv = process.env): string {
  return `reinstall numaru with: ${env[reinstallVariable]?.trim() || "npx numaru@latest"}`;
}

/** The one wording for a part of numaru that cannot be loaded. */
export function unloadable(part: string, cause: unknown, then = "start a new session"): string {
  const reason = (cause instanceof Error ? cause.message : String(cause)).split("\n")[0]!.slice(0, 300);
  return `${part} is unavailable: it could not be loaded (${reason}). Part of this numaru installation is missing; ${reinstallStep()}, then ${then}.`;
}

/** Loads a part; a module that is not there is told with how to put it back, not with a module path. */
export async function loadPart<T>(part: string, load: () => Promise<T>, then?: string): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND" || /cannot find module/i.test(String(error)))
      throw new Error(unloadable(part, error, then), { cause: error });
    throw error;
  }
}
