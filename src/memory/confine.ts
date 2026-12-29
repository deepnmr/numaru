// The limits of a reflection or a dream inside its own process. It has no shell. It reads and writes in its worktree
// and nowhere else, except for its input files, also where there is no sandbox, and it cannot replace a note by accident.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Api, JsonSchema } from "../contract.ts";
import { textResult } from "../contract.ts";
import { headerPattern } from "./files.ts";
import { list, search } from "./look.ts";
import { git } from "./repo.ts";

/** Names of the variables that tell the process what it works on. */
export const messageVariable = "COMMIT_MESSAGE_PATH";
export const baseVariable = "NUMARU_MEMORY_BASE";
export const kindVariable = "NUMARU_MEMORY_KIND";
/** A JSON list of the files outside the worktree that the job may read. */
export const inputsVariable = "NUMARU_MEMORY_INPUTS";
/** The file that says the limits were in force: the engine goes on, with a warning only, when a layer does not load. */
export const guardVariable = "NUMARU_MEMORY_GUARD";
export const guardFile = (message: string) => join(dirname(message), "limits-in-force");
/** A new value for each attempt, which the supervisor reports with its outcome: the proof of one attempt is no proof of another. */
export const proofVariable = "NUMARU_MEMORY_PROOF";

// The engine's write tool makes files that the owner can write, under the umask of the supervisor (0600), and has no
// way to change a mode: a job without its limits cannot make a file of mode 0400, even when it learned the value.
const proofMode = 0o400;
export function showLimits(file: string, proof: string): void {
  writeFileSync(file, proof, { mode: proofMode, flag: "wx" });
}
export function limitsShown(file: string, proof: unknown): boolean {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || (process.platform !== "win32" && (info.mode & 0o777) !== proofMode)) return false;
    return typeof proof === "string" && proof.length > 0 && readFileSync(file, "utf8") === proof;
  } catch {
    return false;
  }
}

const own = ["list_files", "search_files", "revert_file", "delete_file"];
export const jobTools = ["read", "edit", "write", ...own];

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
  const inputs = [...(JSON.parse(env[inputsVariable] ?? "[]") as string[]).map(place), message];

  /** Where the engine will look for this path, or nothing for the spellings it reads in its own way. */
  const locate = (given: unknown) => (typeof given !== "string" || !given || /^(?:~|file:)/.test(given) ? undefined : place(resolve(root, given)));
  const inside = (file: string) => {
    const path = relative(root, file).split(sep).join("/");
    return isAbsolute(path) || path.split("/")[0] === ".." || path.split("/")[0]!.toLowerCase() === ".git" ? undefined : path;
  };
  /** The place in the worktree or of the message file; throws for every other one. */
  function target(given: unknown): { file: string; path: string } {
    const file = locate(given);
    if (file !== undefined && file === message) return { file, path: "" };
    const path = file === undefined ? undefined : inside(file);
    if (file === undefined || !path) throw new Error(`Only files under ${root} can be changed, and ${String(given)} is not one of them. Use the same path below MEMORY_DIR.`);
    return { file, path };
  }
  function readable(given: unknown): string {
    const file = locate(given);
    if (file === undefined || (inside(file) === undefined && !inputs.includes(file)))
      throw new Error(`Only the files under ${root} and the input files of this job can be read, and ${String(given)} is not one of them. For a file of the memory use the same path below MEMORY_DIR.`);
    // For a name that does not exist the engine tries other spellings, which nobody has checked.
    if (!existsSync(file)) throw new Error(`${String(given)} does not exist.`);
    return file;
  }
  function check(action: "create" | "change" | "delete", given: unknown): { file: string; path: string } {
    const found = target(given);
    const { file, path } = found;
    if (!path) {
      if (action === "delete") throw new Error("The file with the commit message is overwritten with write, not deleted.");
      return found;
    }
    if (!dream && path.toLowerCase().startsWith("notes/facts/")) throw new Error(`${path}: only the extraction of facts and dreams change notes/facts/. Put what you learned into another note.`);
    if (!existsSync(file)) {
      if (action === "change") throw new Error(`${path} does not exist. Make a new file with write.`);
      return found;
    }
    if (action === "create") throw new Error(`${path} exists already, and write only makes new files. Change it with edit, take your changes back with revert_file, or remove it with delete_file.`);
    if (action === "delete" && path.toLowerCase() === "system/boundaries.md") throw new Error(`${path} belongs to the person and stays.`);
    if (lstatSync(file).isFile() && /^read_only:[ \t]*["']?true["']?[ \t]*$/m.test(headerPattern.exec(readFileSync(file, "utf8").replace(/\r\n?/g, "\n"))?.[1] ?? ""))
      throw new Error(`${path} is marked read_only and stays as it is.`);
    return found;
  }

  api.on("tool_call", ({ toolName, input }) => {
    if (own.includes(toolName)) return undefined;
    if (!jobTools.includes(toolName)) return { block: true, reason: `${toolName} is not a tool of this job.` };
    try {
      if (toolName === "read") readable(input.path);
      else check(toolName === "write" ? "create" : "change", input.path);
      return undefined;
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
  });

  const path = { type: "string", minLength: 1, description: "Absolute, or relative to MEMORY_DIR" };
  const fileTool = (name: string, description: string, run: (given: unknown, words: unknown) => string, more: { required: string[]; properties: Record<string, JsonSchema> } = { required: ["path"], properties: {} }) =>
    api.registerTool({
      name,
      description,
      parameters: { type: "object", additionalProperties: false, required: more.required, properties: { path, ...more.properties } },
      async execute({ path: given, words }) {
        try {
          return textResult(run(given, words));
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), undefined, true);
        }
      },
    });
  fileTool("list_files", "List all files of the memory, or those below one folder.", (given) => list(root, readable(given ?? root)), { required: [], properties: {} });
  fileTool("search_files", "Find lines in the files of the memory, in one folder or in one input file. Upper and lower case are the same.", (given, words) => search(root, readable(given ?? root), String(words)), {
    required: ["words"],
    properties: { words: { type: "string", minLength: 1, description: "Words as they stand in the text, no patterns; several with | between them: deploy|release day" } },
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
  // Last: whatever failed above must not count as a limit.
  if (env[guardVariable]) showLimits(env[guardVariable], env[proofVariable] ?? "");
}
