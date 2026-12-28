// The processes behind the background jobs: another nmr with one task, few tools, and a time limit.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Api, FeatureModule, ModelRef } from "../contract.ts";
import { textResult } from "../contract.ts";
import { launchInvocation, memoryRole } from "../core/launch.ts";
import { writePrivateFile } from "../core/private-files.ts";
import { baseVariable, confine, jobTools, kindVariable, messageVariable, withoutCredentials } from "./confine.ts";
import { MemoryError } from "./files.ts";
import { parseFact } from "./facts.ts";
import { factsPersona } from "./prompts.ts";
import type { Kind } from "./screen.ts";

export const graceMs = 5000;
const outputVariable = "NUMARU_MEMORY_OUT";
/** Failures that another model may not have. */
export const blockedPattern =
  "\\b(?:401|402|403|408|429|5\\d\\d)\\b|rate.?limit|usage.?limit|quota|overloaded|unavailable|unauthori[sz]ed|api key|not found|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|connection";

export interface JobResult {
  code: number | null;
  timedOut: boolean;
  stderr: string;
  /** The model could not be reached; another one may answer. */
  blocked: boolean;
}
export type RunFacts = (spec: { dir: string; input: string; output: string; model: ModelRef | undefined; deadlineMs: number; signal: AbortSignal }) => Promise<JobResult>;

const common = ["--print", "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-approve"];
const modelFlag = (model: ModelRef | undefined) => (model ? ["--model", `${model.provider}/${model.id}`] : []);

/** Picks facts. This job belongs to the session: it ends with it, and the queue keeps the work. */
export const runFacts: RunFacts = ({ dir, input, output, model, deadlineMs, signal }) => {
  const persona = join(dir, "instructions.md");
  writePrivateFile(persona, factsPersona);
  const { command, args, env } = launchInvocation("off", process.argv, ["--no-session"]);
  const child = spawn(command, [...args, ...common, "--offline", "--tools", "record_fact", "--system-prompt", persona, ...modelFlag(model), `@${input}`], {
    cwd: dir,
    env: { ...withoutCredentials(env), [memoryRole]: "facts", [outputVariable]: output },
    stdio: ["ignore", "ignore", "pipe"],
    shell: false,
  });
  child.unref();
  (child.stderr as unknown as { unref?(): void }).unref?.();
  return new Promise((done) => {
    let stderr = "";
    let timedOut = false;
    const stop = () => {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, graceMs).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, deadlineMs);
    timer.unref();
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const end = (code: number | null, more = "") => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      const said = `${stderr}${more}`;
      done({ code, timedOut, stderr: said, blocked: new RegExp(blockedPattern, "i").test(said) });
    };
    child.stderr.on("data", (chunk: Buffer) => (stderr = `${stderr}${chunk.toString()}`.slice(-65_536)));
    child.on("error", (error) => end(127, error.message));
    child.on("close", (code) => end(code));
  });
};

export type Sandbox = "auto" | "required" | "off";
interface Wrapped {
  command: string;
  args: string[];
  /** Why there is no sandbox although one was wanted. */
  missing?: string;
}
/** The path with links resolved as far as it exists. */
function real(path: string): string {
  return existsSync(path) ? realpathSync(path) : join(real(dirname(path)), basename(path));
}
const findProgram = (name: string) => ["/usr/bin", "/bin", "/usr/local/bin", ...(process.env.PATH ?? "").split(":")].map((dir) => join(dir, name)).find((path) => path.startsWith("/") && existsSync(path));
let bubblewrap: string | undefined;

/**
 * Lets a job write only where it has to, and keeps the memories of other projects out of its sight. `fixed` names what
 * stays read-only although it lies inside a writable folder.
 */
export function sandboxed(
  policy: Sandbox,
  inner: { command: string; args: readonly string[]; cwd: string },
  { writable, hidden, fixed = [] }: { writable: readonly string[]; hidden: readonly string[]; fixed?: readonly string[] },
  platform: NodeJS.Platform = process.platform,
): Wrapped {
  const plain = { command: inner.command, args: [...inner.args] };
  if (policy === "off") return plain;
  const without = (missing: string): Wrapped => {
    if (policy === "required") throw new MemoryError(`No sandbox for the memory job: ${missing}.`);
    return { ...plain, missing };
  };
  if (platform === "darwin") {
    const program = findProgram("sandbox-exec");
    if (!program) return without("sandbox-exec was not found");
    const folder = (path: string) => `(subpath ${JSON.stringify(real(path))})`;
    const profile = [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      `(allow file-write* ${writable.map(folder).join(" ")} (literal "/dev/null") (literal "/dev/tty"))`,
      ...(fixed.length ? [`(deny file-write* ${fixed.map(folder).join(" ")})`] : []),
      ...(hidden.length ? [`(deny file-read* ${hidden.map(folder).join(" ")})`] : []),
    ].join("\n");
    return { command: program, args: ["-p", profile, "--", inner.command, ...inner.args] };
  }
  if (platform === "linux") {
    const program = findProgram("bwrap");
    if (!program) return without("bwrap was not found");
    if (bubblewrap === undefined)
      try {
        execFileSync(program, ["--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "true"], { stdio: "pipe", timeout: 5000 });
        bubblewrap = "";
      } catch (error) {
        bubblewrap = `bwrap cannot start here: ${error instanceof Error ? error.message.split("\n").slice(0, 2).join(" ") : "unknown"}`;
      }
    if (bubblewrap) return without(bubblewrap);
    return {
      command: program,
      args: [
        ...["--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev"],
        ...hidden.flatMap((path) => ["--tmpfs", real(path)]),
        ...writable.flatMap((path) => ["--bind", real(path), real(path)]),
        ...fixed.filter((path) => existsSync(path)).flatMap((path) => ["--ro-bind", real(path), real(path)]),
        ...["--chdir", real(inner.cwd), "--", inner.command, ...inner.args],
      ],
    };
  }
  return without(`there is none for ${platform}`);
}

export interface TidySpec {
  dir: string;
  worktree: string;
  kind: Kind;
  /** The commit the job starts from. */
  base: string;
  /** Where the job leaves the message for the commit that is made for it. */
  message: string;
  agentDir: string;
  persona: string;
  task: string;
  models: readonly ModelRef[];
  env: Record<string, string>;
  deadlineAt: number;
  sandbox: Sandbox;
  hidden: readonly string[];
}
export interface Started {
  pid: number | undefined;
  /** Resolves when the supervisor has ended. */
  ended: Promise<void>;
  warning: string | undefined;
}
export type RunTidy = (spec: TidySpec) => Started;

/** Parts of the agent folder that decide what programs may do: a job must not reach them. */
const own = ["engine.json", "layer-data", "extensions", "skills", "prompts", "mcp.json"];

/** Starts a reflection or dream job. It goes on when this session ends; its supervisor writes down how it went. */
export const runTidy: RunTidy = (spec) => {
  const persona = join(spec.dir, "instructions.md");
  const task = join(spec.dir, "task.md");
  writePrivateFile(persona, spec.persona);
  writePrivateFile(task, spec.task);
  const session = join(spec.dir, "session");
  const temporary = join(spec.dir, "tmp");
  for (const dir of [session, temporary, dirname(spec.message)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { command, args, env } = launchInvocation("off", process.argv, []);
  let warning: string | undefined;
  const attempts = (spec.models.length > 0 ? spec.models : [undefined]).map((model) => {
    const wrapped = sandboxed(
      spec.sandbox,
      { command, args: [...args, ...common, "--session-dir", session, "--tools", jobTools.join(","), "--system-prompt", persona, ...modelFlag(model), `@${task}`], cwd: spec.worktree },
      { writable: [spec.worktree, dirname(spec.message), spec.agentDir, session, temporary], hidden: spec.hidden, fixed: own.map((name) => join(spec.agentDir, name)) },
    );
    warning = wrapped.missing;
    return { command: wrapped.command, args: wrapped.args, model: model && `${model.provider}/${model.id}` };
  });
  const file = join(spec.dir, "supervise.json");
  writePrivateFile(
    file,
    JSON.stringify({ dir: spec.dir, cwd: spec.worktree, attempts, deadlineAt: spec.deadlineAt, graceMs, blocked: blockedPattern, env: { ...spec.env, [messageVariable]: spec.message, [baseVariable]: spec.base, [kindVariable]: spec.kind, TMPDIR: temporary } }),
  );
  // Keys of the providers stay in the environment, because the job calls a model; they are never written down.
  const child = spawn(process.execPath, [fileURLToPath(new URL("./supervisor.mjs", import.meta.url)), file], {
    cwd: spec.dir,
    env: { ...withoutCredentials(env), [memoryRole]: "tidy" },
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.unref();
  return { pid: child.pid, warning, ended: new Promise((done) => void child.on("error", () => done()).on("close", () => done())) };
};

/** What such a job process runs with instead of the features of a session. */
export const memoryJob: FeatureModule = {
  name: "memory-job",
  setup(api: Api) {
    if (process.env[memoryRole] !== "facts") {
      confine(api);
      return;
    }
    let count = 0;
    api.registerTool({
      name: "record_fact",
      description: "Keep one lasting fact from the conversations in the message.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["scope", "text", "date"],
        properties: {
          scope: { type: "string", enum: ["person", "project"] },
          person: {
            type: "object",
            additionalProperties: false,
            required: ["name", "aliases"],
            properties: { name: { type: "string" }, aliases: { type: "array", items: { type: "string" } } },
          },
          text: { type: "string", minLength: 1, maxLength: 2000 },
          date: { type: "string", description: "YYYY-MM-DD" },
        },
      },
      async execute(args) {
        try {
          appendFileSync(process.env[outputVariable] ?? "", `${JSON.stringify(parseFact(args))}\n`, { mode: 0o600 });
          return textResult(`Kept (${++count}).`);
        } catch (error) {
          return textResult(`Not kept: ${error instanceof Error ? error.message : String(error)}`, undefined, true);
        }
      },
    });
  },
};
