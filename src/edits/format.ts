import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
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
  bun: boolean;
}
export interface Formatter {
  tool: "biome" | "prettier" | "bun fmt" | "bun format" | "rustfmt" | "gofmt" | "ruff";
  /** Makes it read the text from its input and write the result to its output; `file` only tells what the text is. */
  args: (file: string) => string[];
  /** Its settings may be a program of the project. */
  runsProjectCode?: boolean;
}

/** The formatter a project has chosen for a file, by the files in its folder. */
export function chooseFormatter(names: readonly string[], file: string, pyproject: () => string): Formatter | undefined {
  const has = (...wanted: string[]) => wanted.some((name) => names.includes(name));
  const kind = extname(file);
  if (has("biome.json", "biome.jsonc")) return { tool: "biome", args: (path) => ["format", `--stdin-file-path=${path}`] };
  if (names.some((name) => name.startsWith(".prettierrc") || name.startsWith("prettier.config."))) return { tool: "prettier", args: (path) => ["--stdin-filepath", path], runsProjectCode: true };
  if (has("rustfmt.toml", "Cargo.toml")) return kind === ".rs" ? { tool: "rustfmt", args: () => [] } : undefined;
  if (has("go.mod")) return kind === ".go" ? { tool: "gofmt", args: () => [] } : undefined;
  if (kind === ".py" && (has("ruff.toml") || (has("pyproject.toml") && /^\s*\[tool\.ruff\]/m.test(pyproject())))) return { tool: "ruff", args: (path) => ["format", "--stdin-filename", path, "-"] };
  return undefined;
}

interface Finished {
  code: number | "missing" | "timeout";
  output: Buffer;
}
function run(command: string, args: string[], cwd: string, timeoutMs: number, input?: Buffer): Promise<Finished> {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: childEnvironment(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const parts: Buffer[] = [];
    const end = (code: Finished["code"]) => {
      clearTimeout(timer);
      done({ code, output: Buffer.concat(parts) });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      // A program it started may still hold the output open.
      child.stdout.destroy();
      end("timeout");
    }, timeoutMs);
    child.once("error", () => end("missing"));
    child.once("close", (code) => end(code ?? 1));
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    // A program that ends without reading everything closes the pipe; its exit code tells the rest.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

const bunMarkers = ["bun.lock", "bun.lockb", "bunfig.toml"];
const runnable = ["", ".tsx", ".ts", ".jsx", ".cts", ".cjs", ".js", ".mjs", ".mts"];
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
const manifest = (dir: string): { packageManager?: unknown; scripts?: unknown } => {
  try {
    const value: unknown = JSON.parse(read(join(dir, "package.json")));
    return value !== null && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
};

/** The Bun project a folder belongs to. The walk ends at the repository and never reads the home folder or above it. */
export function bunProject(start: string, home = homedir()): string | undefined {
  // Either path may lead through a link, so both are compared as they really are.
  const homes = new Set([resolve(home), resolve(real(home))]);
  for (let dir = resolve(real(start)); !homes.has(dir); dir = dirname(dir)) {
    if (bunMarkers.some((name) => existsSync(join(dir, name))) || String(manifest(dir).packageManager).startsWith("bun@")) return dir;
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return undefined;
  }
  return undefined;
}

/** `bun <name>` runs the project's own script, file or installed program of that name instead of its formatter. */
export function shadowed(name: string, root: string): boolean {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) {
      const { scripts } = manifest(dir);
      if (scripts !== null && typeof scripts === "object" && typeof (scripts as Record<string, unknown>)[name] === "string") return true;
      break;
    }
    if (dirname(dir) === dir) break;
  }
  const base = join(root, name);
  if (runnable.some((ending) => isFile(`${base}${ending}`)) || ["package.json", ...runnable.slice(1).map((ending) => `index${ending}`)].some((file) => isFile(join(base, file)))) return true;
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules", ".bin", name))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** What each bun binary answered: only a definite answer is kept, and a changed binary is asked again. */
const probed = new Map<string, Promise<boolean | undefined>>();
const unformatted = "const a=1\n";
/** Whether `bun <name>` formats text on its input. An older bun calls it format, a newer one fmt; neither is certain. */
function formats(bun: string, name: string, timeoutMs: number): Promise<boolean | undefined> {
  const stat = statSync(bun, { throwIfNoEntry: false });
  const key = `${bun}\0${stat?.mtimeMs}:${stat?.size}\0${name}`;
  const known = probed.get(key);
  if (known) return known;
  const asked = (async () => {
    // An empty folder, so that no script of a project answers in its place.
    const empty = mkdtempSync(join(tmpdir(), "numaru-bun-"));
    try {
      const { code, output } = await run(bun, [name, `--stdin-filepath=${join(empty, "probe.ts")}`], empty, timeoutMs, Buffer.from(unformatted));
      if (code === "missing" || code === "timeout") return undefined;
      return code === 0 && output.length > 0 && output.toString("utf8") !== unformatted;
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  })();
  probed.set(key, asked);
  void asked.then((answer) => answer === undefined && probed.delete(key));
  return asked;
}

/** In a Bun project the formatter of bun stands in for prettier, when this bun has one the project does not hide. */
export async function bunFormatter(root: string, bun: string | undefined, timeoutMs = 10_000, home = homedir()): Promise<Formatter | undefined> {
  if (!bun || bunProject(root, home) === undefined) return undefined;
  for (const name of ["fmt", "format"] as const)
    if (!shadowed(name, root) && (await formats(bun, name, timeoutMs))) return { tool: `bun ${name}`, args: (path) => [name, `--stdin-filepath=${path}`], runsProjectCode: true };
  return undefined;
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
        bun: { type: "boolean", description: "In a Bun project with prettier settings, format with bun fmt instead when this bun has a formatter and no script of the project takes its name" },
      },
    },
    defaults: { mode: "best-effort", languages: {}, maxFileBytes: 1_048_576, timeoutMs: 3000, bun: false },
  },
  setup(api, shared) {
    // Each session hears once about a formatter that is missing.
    const noted = new Set<string>();
    api.on("session_start", () => noted.clear());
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
      const { mode, languages, maxFileBytes, timeoutMs, bun } = shared.settings<Settings>("format");
      const change = mode === "off" ? undefined : changeOf(event, context.cwd);
      if (!change?.inside || languages[languageOf(change.file)] === false) return undefined;
      const { file, shown } = change;
      if ([...running.values()].includes(file)) return undefined;
      const root = file.slice(0, file.length - shown.length - 1);
      const chosen = chooseFormatter(readdirSync(root), file, () => read(join(root, "pyproject.toml")));
      if (!chosen || statSync(file).size > maxFileBytes) return undefined;
      const git = executable("git", root);
      if (git && (await run(git, ["-c", "core.fsmonitor=false", "check-ignore", "-q", "--", shown], root, timeoutMs)).code === 0) return undefined;

      const trusted = trustedWorkspace(api, root);
      // Like prettier, bun reads settings of the project that may name its plugins.
      const formatter = (chosen.tool === "prettier" && bun && trusted && (await bunFormatter(root, executable("bun", root, trusted, true)))) || chosen;
      const { tool, args, runsProjectCode } = formatter;
      const command = runsProjectCode && !trusted ? undefined : executable(tool.split(" ")[0]!, root, trusted, true);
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
        const { mtimeMs } = statSync(file);
        const { code, output: after } = await run(command, args(file), root, timeoutMs, before);
        if (code === "missing") return "missing";
        if (code !== 0 || after.equals(before) || (after.length === 0 && before.length > 0)) return undefined;
        // Somebody else, a helper or an editor, may have written the file in the meantime. Their text stays.
        if (statSync(file).mtimeMs !== mtimeMs || !readFileSync(file).equals(before)) return undefined;
        writeFileSync(file, after);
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
