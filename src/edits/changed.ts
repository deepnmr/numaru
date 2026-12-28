import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import type { HookEvents } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";

export interface Change {
  /** Real path of the changed file. */
  file: string;
  /** The path as it is told to the model: below the workspace, or absolute. */
  shown: string;
  /** Text that was put in. `before` is what it replaced; a whole written file has none. */
  pieces: { before: string; after: string }[];
  inside: boolean;
}

/** What a successful edit or write call of the engine changed. */
export function changeOf(event: HookEvents["tool_result"], cwd: string): Change | undefined {
  const { toolName, isError, input } = event;
  if (isError || (toolName !== "edit" && toolName !== "write") || !isRecord(input) || typeof input.path !== "string") return undefined;
  let root: string;
  let file: string;
  try {
    root = realpathSync(cwd);
    file = realpathSync(resolve(cwd, input.path));
  } catch {
    return undefined;
  }
  const below = relative(root, file);
  const inside = below !== "" && below !== ".." && !below.startsWith(`..${sep}`) && resolve(root, below) === file;
  const pieces =
    toolName === "write"
      ? [{ before: "", after: typeof input.content === "string" ? input.content : "" }]
      : [...(Array.isArray(input.edits) ? input.edits : []), input].flatMap((edit: unknown) =>
          isRecord(edit) && typeof edit.oldText === "string" && typeof edit.newText === "string" ? [{ before: edit.oldText, after: edit.newText }] : [],
        );
  return { file, shown: inside ? below : file, pieces, inside };
}
