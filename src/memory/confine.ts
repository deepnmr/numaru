// The limits of a reflection or a dream inside its own process. It has no shell. It writes in its worktree and nowhere
// else, also where there is no sandbox, and it cannot replace a note by accident.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Api } from "../contract.ts";
import { textResult } from "../contract.ts";
import { headerPattern } from "./files.ts";
import { git } from "./repo.ts";

/** Names of the variables that tell the process what it works on. */
export const messageVariable = "COMMIT_MESSAGE_PATH";
export const baseVariable = "NUMARU_MEMORY_BASE";
export const kindVariable = "NUMARU_MEMORY_KIND";

const reading = ["read", "grep", "find", "ls"];
const own = ["revert_file", "delete_file"];
export const jobTools = [...reading, "edit", "write", ...own];

/** Credentials for the repositories of the person. A job over the memory has no use for them; keys of models stay. */
const credentials = /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GITLAB_TOKEN|SSH_AUTH_SOCK|SSH_ASKPASS|GIT_.*)$/i;
export const withoutCredentials = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !credentials.test(name)));

/** Where a path leads, also when its last parts do not exist yet. */
function place(path: string): string {
  try {
    lstatSync(path);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") || dirname(path) === path) throw error;
    return join(place(dirname(path)), basename(path));
  }
  return realpathSync(path);
}

export function confine(api: Api, env: NodeJS.ProcessEnv = process.env): void {
  const root = realpathSync(env.MEMORY_DIR ?? "");
  const message = place(env[messageVariable] ?? "");
  const base = env[baseVariable] ?? "";
  const dream = env[kindVariable] === "dream";

  /** The place in the worktree or of the message file; throws for every other one. */
  function target(given: unknown): { file: string; path: string } {
    const refuse = () => new Error(`Only files under ${root} can be changed, and ${String(given)} is not one of them. Use the same path below MEMORY_DIR.`);
    // The engine reads these spellings in its own way.
    if (typeof given !== "string" || !given || /^(?:~|file:)/.test(given)) throw refuse();
    const file = place(resolve(root, given));
    const path = relative(root, file).split(sep).join("/");
    if (file === message) return { file, path: "" };
    if (!path || isAbsolute(path) || path.split("/")[0] === ".." || path.split("/")[0]!.toLowerCase() === ".git") throw refuse();
    return { file, path };
  }
  function check(action: "create" | "change" | "delete", given: unknown): { file: string; path: string } {
    const found = target(given);
    const { file, path } = found;
    if (!path) {
      if (action === "delete") throw new Error("The file with the commit message is overwritten with write, not deleted.");
      return found;
    }
    if (!dream && path.toLowerCase().startsWith("notes/facts/")) throw new Error(`${path}: only the extraction of facts and dreams change notes/facts/. Put what you learned into another note.`);
    if (!existsSync(file)) return found;
    if (action === "create") throw new Error(`${path} exists already, and write only makes new files. Change it with edit, take your changes back with revert_file, or remove it with delete_file.`);
    if (action === "delete" && path.toLowerCase() === "system/boundaries.md") throw new Error(`${path} belongs to the person and stays.`);
    if (lstatSync(file).isFile() && /^read_only:[ \t]*["']?true["']?[ \t]*$/m.test(headerPattern.exec(readFileSync(file, "utf8").replace(/\r\n?/g, "\n"))?.[1] ?? ""))
      throw new Error(`${path} is marked read_only and stays as it is.`);
    return found;
  }

  api.on("tool_call", ({ toolName, input }) => {
    if (reading.includes(toolName) || own.includes(toolName)) return undefined;
    if (toolName !== "edit" && toolName !== "write") return { block: true, reason: `${toolName} is not a tool of this job.` };
    try {
      check(toolName === "write" ? "create" : "change", input.path);
      return undefined;
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
  });

  const fileTool = (name: string, description: string, run: (given: unknown) => string) =>
    api.registerTool({
      name,
      description,
      parameters: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, description: "Absolute, or relative to MEMORY_DIR" } } },
      async execute({ path }) {
        try {
          return textResult(run(path));
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), undefined, true);
        }
      },
    });
  fileTool("revert_file", "Take back everything this run changed in one memory file. A file this run made is removed.", (given) => {
    const { file, path } = target(given);
    if (!path) throw new Error("The file with the commit message is not part of the memory.");
    const before = git(root, ["cat-file", "blob", `${base}:${path}`], { accept: "any" });
    if (before.code !== 0) {
      if (!existsSync(file)) throw new Error(`${path} did not exist when this run began, and does not now.`);
      rmSync(file);
      return `Removed ${path}, which this run had made.`;
    }
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, before.stdout, { mode: 0o600 });
    return `${path} is again what it was when this run began.`;
  });
  fileTool("delete_file", "Delete one memory file.", (given) => {
    const { file, path } = check("delete", given);
    if (!existsSync(file)) throw new Error(`${path} does not exist.`);
    if (!lstatSync(file).isFile()) throw new Error(`${path} is not a file.`);
    rmSync(file);
    return `Deleted ${path}.`;
  });
}
