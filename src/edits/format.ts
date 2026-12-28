import { spawn } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import type { FeatureModule } from "../contract.ts";
import { childEnvironment } from "../core/child-environment.ts";
import { executable } from "../core/executable.ts";
import { trustedWorkspace } from "../shared.ts";
import { changeOf } from "../core/changed.ts";

interface Settings {
  mode: "off" | "best-effort" | "required";
  languages: Record<string, boolean>;
  maxFileBytes: number;
  timeoutMs: number;
}
export interface Formatter {
  tool: "biome" | "prettier" | "rustfmt" | "gofmt" | "ruff";
  args: string[];
  /** Its settings may be a program of the project. */
  runsProjectCode?: boolean;
}

/** The formatter a project has chosen for a file, by the files in its folder. */
export function chooseFormatter(names: readonly string[], file: string, pyproject: () => string): Formatter | undefined {
  const has = (...wanted: string[]) => wanted.some((name) => names.includes(name));
  const kind = extname(file);
  if (has("biome.json", "biome.jsonc")) return { tool: "biome", args: ["format", "--write"] };
  if (names.some((name) => name.startsWith(".prettierrc") || name.startsWith("prettier.config."))) return { tool: "prettier", args: ["--write"], runsProjectCode: true };
  if (has("rustfmt.toml", "Cargo.toml")) return kind === ".rs" ? { tool: "rustfmt", args: [] } : undefined;
  if (has("go.mod")) return kind === ".go" ? { tool: "gofmt", args: ["-w"] } : undefined;
  if (kind === ".py" && (has("ruff.toml") || (has("pyproject.toml") && /^\s*\[tool\.ruff\]/m.test(pyproject())))) return { tool: "ruff", args: ["format"] };
  return undefined;
}

function run(command: string, args: string[], cwd: string, timeoutMs: number): Promise<number | "missing" | "timeout"> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: childEnvironment(), stdio: "ignore", windowsHide: true });
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.once("error", () => {
      clearTimeout(timer);
      done("missing");
    });
    // The end is waited for, so that a program that was stopped cannot write after its file was put back.
    child.once("exit", (code) => {
      clearTimeout(timer);
      done(late ? "timeout" : (code ?? 1));
    });
  });
}

const languageOf = (file: string) => ({ ".ts": "typescript", ".tsx": "typescript", ".py": "python" })[extname(file)] ?? extname(file).slice(1);
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

export const format: FeatureModule = {
  name: "format",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", enum: ["off", "best-effort", "required"], description: "Format a file after an edit with the formatter the project has set up; required reports a missing one as an error" },
        languages: { type: "object", additionalProperties: { type: "boolean" }, description: "false leaves a language out: typescript, python, or the ending of the file" },
        maxFileBytes: { type: "integer", minimum: 1, maximum: 104857600, description: "Larger files are left alone" },
        timeoutMs: { type: "integer", minimum: 1, maximum: 30000, description: "Time limit of one run" },
      },
    },
    defaults: { mode: "best-effort", languages: {}, maxFileBytes: 1_048_576, timeoutMs: 3000 },
  },
  setup(api, shared) {
    const noted = new Set<string>();
    const busy = new Map<string, Promise<unknown>>();
    // Calls of one answer run side by side. Only the last edit of a file is followed by formatting, so that the formatter
    // never writes over an edit that is still at work.
    const running = new Map<string, string>();
    api.on("turn_start", () => running.clear());
    api.on("tool_call", ({ toolName, toolCallId, input }, context) => {
      if ((toolName === "edit" || toolName === "write") && typeof input.path === "string") running.set(toolCallId, real(resolve(context.cwd, input.path)));
      return undefined;
    });
    api.on("tool_result", async (event, context) => {
      running.delete(event.toolCallId);
      const { mode, languages, maxFileBytes, timeoutMs } = shared.settings<Settings>("format");
      const change = mode === "off" ? undefined : changeOf(event, context.cwd);
      if (!change?.inside || languages[languageOf(change.file)] === false) return undefined;
      const { file, shown } = change;
      if ([...running.values()].includes(file)) return undefined;
      const root = file.slice(0, file.length - shown.length - 1);
      const formatter = chooseFormatter(readdirSync(root), file, () => read(join(root, "pyproject.toml")));
      if (!formatter || statSync(file).size > maxFileBytes) return undefined;
      const { tool, args, runsProjectCode } = formatter;
      const git = executable("git", root);
      if (git && (await run(git, ["-c", "core.fsmonitor=false", "check-ignore", "-q", "--", shown], root, timeoutMs)) === 0) return undefined;

      const trusted = trustedWorkspace(api, root);
      const command = runsProjectCode && !trusted ? undefined : executable(tool, root, trusted, true);
      const missing = () => {
        const reason =
          runsProjectCode && !trusted
            ? `${tool} was not run on ${shown}: its settings can be a program. Add ${root} to trustedWorkspaces to allow it.`
            : `The formatter ${tool} is not installed${trusted ? "" : " outside the project, and programs of the project run only when its folder is in trustedWorkspaces"}. ${basename(file)} was not formatted.`;
        if (mode === "required") return { content: [...event.content, { type: "text" as const, text: reason }], isError: true };
        if (!noted.has(tool)) context.ui.notify(reason, "warning");
        noted.add(tool);
        return undefined;
      };
      if (!command) return missing();

      const turn = (busy.get(file) ?? Promise.resolve()).then(async () => {
        const before = readFileSync(file);
        const code = await run(command, [...args, file], root, timeoutMs);
        const after = readFileSync(file);
        if (after.equals(before)) return code === "missing" ? "missing" : undefined;
        if (code !== 0) {
          writeFileSync(file, before);
          return undefined;
        }
        return after.toString("utf8").split("\n").length - before.toString("utf8").split("\n").length;
      });
      const settled = turn.catch(() => undefined);
      busy.set(file, settled);
      const result = await settled;
      if (busy.get(file) === settled) busy.delete(file);
      if (result === "missing") return missing();
      if (result === undefined) return undefined;
      return {
        content: [
          ...event.content,
          { type: "text" as const, text: `numaru formatted ${shown} with ${tool} (+${Math.max(0, result)}/-${Math.max(0, -result)} lines). The file is different now: read it again before you replace exact text in it.` },
        ],
      };
    });
  },
};
