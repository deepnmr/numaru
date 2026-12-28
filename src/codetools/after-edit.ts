import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Api } from "../contract.ts";
import { changeOf } from "../core/changed.ts";
import type { Findings } from "./index.ts";
import { MissingServer } from "./servers.ts";

/** The engine withholds a tool result whose hook takes a minute, so the check gives up long before. */
const longestMs = 20_000;
const markers = [".git", "package.json", "tsconfig.json", "pyproject.toml", "go.mod", "Cargo.toml"];

function inProject(file: string, root: string): boolean {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (markers.some((name) => existsSync(join(folder, name)))) return true;
    if (folder === root || folder === dirname(folder)) return false;
  }
}

export interface Checker {
  settings(): { afterEdit: boolean; maxChars: number };
  handles(file: string): boolean;
  trusted(root: string): boolean;
  diagnose(files: string[], root: string, signal?: AbortSignal): Promise<Findings>;
}

/** After an edit in a trusted folder, the errors the language server sees in the file go to the model with the result. */
export function afterEdit(api: Api, checker: Checker): void {
  const told = new Set<string>();
  api.on("session_start", () => told.clear());
  api.on("tool_result", async (event, context) => {
    const { afterEdit, maxChars } = checker.settings();
    const change = afterEdit ? changeOf(event, context.cwd) : undefined;
    if (!change?.inside || !checker.handles(change.file)) return undefined;
    const { file, shown } = change;
    const root = file.slice(0, file.length - shown.length - 1);
    if (!checker.trusted(root)) return undefined;

    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), longestMs);
    const late = new Promise<undefined>((done) => stop.signal.addEventListener("abort", () => done(undefined), { once: true }));
    const found = await Promise.race([checker.diagnose([file], root, stop.signal).catch(() => undefined), late]);
    clearTimeout(timer);
    if (!found) return undefined;

    const add = (text: string) => ({ content: [...event.content, { type: "text" as const, text: text.slice(0, maxChars) }] });
    const error = found.failed[0]?.error;
    if (error) {
      const kind = error.message.replace(/\d+/g, "");
      if (told.has(kind) || (error instanceof MissingServer && !inProject(file, root))) return undefined;
      told.add(kind);
      const advice = error instanceof MissingServer ? " Ask the user before you install it." : "";
      return add(`numaru could not check ${shown} with a language server. The edit itself is not affected. ${error.message}${advice}`);
    }
    const errors = found.diagnostics.filter(({ severity }) => severity === "error");
    if (errors.length === 0) return undefined;
    const lines = errors.map(({ line, column, message }) => `${shown}:${line}:${column} ${message}`).join("\n");
    return add(
      found.earlier.length > 0
        ? `The language server has not answered for the new text of ${shown} yet. The edit itself is not affected. Its errors for the text before were:\n${lines}`
        : `The language server reports errors in ${shown}. Fix those that belong to your change:\n${lines}`,
    );
  });
}
