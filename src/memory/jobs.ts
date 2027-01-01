// The processes behind the background jobs: another nmr with one task, few tools, and a time limit.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Api, FeatureModule, ModelRef } from "../contract.ts";
import { textResult } from "../contract.ts";
import { launchInvocation, memoryRole } from "../core/launch.ts";
import { writePrivateFile } from "../core/private-files.ts";
import { baseVariable, confine, guardFile, guardVariable, inputsVariable, jobTools, kindVariable, messageVariable, withoutCredentials } from "./confine.ts";
import { MemoryError } from "./files.ts";
import { parseRecord, personsTurn, recordLimits } from "./agreements.ts";
import { parseFact, type Payload } from "./facts.ts";
import { factsPersona } from "./prompts.ts";
import type { Kind } from "./screen.ts";

export const graceMs = 5000;
const outputVariable = "NUMARU_MEMORY_OUT";
const inputVariable = "NUMARU_MEMORY_IN";
/** Left by a fact extraction that ended itself after a call was refused twice. */
export const endedFile = (output: string) => `${output}.ended`;
/** Where a fact extraction keeps the agreements it recorded. */
export const agreementsFile = (output: string) => `${output}.agreements`;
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

const common = ["--print", "--no-extensions", "--extension", "builtin:layers", "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-approve"];
const modelFlag = (model: ModelRef | undefined) => (model ? ["--model", `${model.provider}/${model.id}`] : []);

/** What nmr is started with to pick facts; the live scenario that measures the extraction starts the same job. */
export function factsJob({ input, output, persona, model }: { input: string; output: string; persona: string; model: ModelRef | undefined }): { args: string[]; env: Record<string, string> } {
  // Agreements are counted only when the payload brings them.
  const tools = (JSON.parse(readFileSync(input, "utf8")) as Payload).agreements === undefined ? "record_fact" : "record_fact,record_agreement";
  return {
    args: [...common, "--offline", "--tools", tools, "--system-prompt", persona, ...modelFlag(model), `@${input}`],
    env: { [memoryRole]: "facts", [outputVariable]: output, [inputVariable]: input },
  };
}

/** Picks facts. This job belongs to the session: it ends with it, and the queue keeps the work. */
export const runFacts: RunFacts = ({ dir, input, output, model, deadlineMs, signal }) => {
  const persona = join(dir, "instructions.md");
  writePrivateFile(persona, factsPersona);
  const { command, args, env } = launchInvocation("off", process.argv, ["--no-session"]);
  const job = factsJob({ input, output, persona, model });
  const child = spawn(command, [...args, ...job.args], {
    cwd: dir,
    env: { ...withoutCredentials(env), ...job.env },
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

const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/**
 * Lets a job write only where it has to, and keeps the memories of other projects out of its sight. `fixed` names what
 * stays read-only although it lies inside a writable folder; a writable folder inside a fixed one stays writable.
 */
export function sandboxed(
  policy: Sandbox,
  inner: { command: string; args: readonly string[]; cwd: string },
  { writable, hidden, fixed = [] }: { writable: readonly string[]; hidden: readonly string[]; fixed?: readonly string[] },
  platform: NodeJS.Platform = process.platform,
  find = findProgram,
): Wrapped {
  const plain = { command: inner.command, args: [...inner.args] };
  if (policy === "off") return plain;
  const unseen = hidden.map(real);
  const shut = fixed.map(real);
  // The agent folder may hold the memory itself, so the order of the rules decides which one wins.
  const open = [...new Set(writable.map(real))].filter((path) => !unseen.some((folder) => within(path, folder))).sort((a, b) => a.length - b.length);
  const reopened = open.filter((path) => shut.some((folder) => within(path, folder) && path !== folder));
  const without = (missing: string): Wrapped => {
    if (policy === "required") throw new MemoryError(`No sandbox for the memory job: ${missing}.`);
    return { ...plain, missing };
  };
  if (platform === "darwin") {
    const program = find("sandbox-exec");
    if (!program) return without("sandbox-exec was not found");
    const folder = (path: string) => `(subpath ${JSON.stringify(real(path))})`;
    const profile = [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      `(allow file-write* ${open.map(folder).join(" ")} (literal "/dev/null") (literal "/dev/tty"))`,
      ...(shut.length ? [`(deny file-write* ${shut.map(folder).join(" ")})`] : []),
      ...(reopened.length ? [`(allow file-write* ${reopened.map(folder).join(" ")})`] : []),
      ...(unseen.length ? [`(deny file-read* file-write* ${unseen.map(folder).join(" ")})`] : []),
    ].join("\n");
    return { command: program, args: ["-p", profile, "--", inner.command, ...inner.args] };
  }
  if (platform === "linux") {
    const program = find("bwrap");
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
        ...open.flatMap((path) => ["--bind", path, path]),
        ...shut.filter((path) => existsSync(path)).flatMap((path) => ["--ro-bind", path, path]),
        ...unseen.flatMap((path) => ["--tmpfs", path]),
        ...reopened.flatMap((path) => ["--bind", path, path]),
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
  /** The files outside the worktree that the job may read. */
  inputs: readonly string[];
  agentDir: string;
  persona: string;
  task: string;
  models: readonly ModelRef[];
  env: Record<string, string>;
  deadlineAt: number;
  sandbox: Sandbox;
  hidden: readonly string[];
  /** The folder of all memories: read-only for the job but for its own folders. */
  memories: string;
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
      { writable: [spec.worktree, dirname(spec.message), spec.agentDir, session, temporary], hidden: spec.hidden, fixed: [...own.map((name) => join(spec.agentDir, name)), spec.memories] },
    );
    warning = wrapped.missing;
    return { command: wrapped.command, args: wrapped.args, model: model && `${model.provider}/${model.id}` };
  });
  const file = join(spec.dir, "supervise.json");
  const guard = guardFile(spec.message);
  const variables = { [messageVariable]: spec.message, [baseVariable]: spec.base, [kindVariable]: spec.kind, [inputsVariable]: JSON.stringify(spec.inputs), [guardVariable]: guard, TMPDIR: temporary };
  writePrivateFile(
    file,
    JSON.stringify({ dir: spec.dir, cwd: spec.worktree, attempts, deadlineAt: spec.deadlineAt, graceMs, blocked: blockedPattern, guard, env: { ...spec.env, ...variables } }),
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
    let ended = false;
    // A model that sends a refused call again would send it until the time limit.
    const refused = new Set<string>();
    const output = process.env[outputVariable] ?? "";
    const refuse = (args: unknown, reason: string, abort: () => void) => {
      const call = JSON.stringify(args, (_key, value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value));
      if (!refused.has(call)) {
        refused.add(call);
        return textResult(`Not kept: ${reason} Correct this call or leave it out; the same call is not taken.`, undefined, true);
      }
      ended = true;
      // The engine counts the stop as a failure; this file says that it was meant.
      writeFileSync(endedFile(output), "", { mode: 0o600 });
      abort();
      return textResult(`Not kept: ${reason} This same call was refused before, so the run ends here; what was kept so far stays.`, undefined, true);
    };
    let payload: Payload | undefined;
    const given = () => (payload ??= JSON.parse(readFileSync(process.env[inputVariable] ?? "", "utf8")) as Payload);
    const turn = (what: string) => ({
      type: "object",
      additionalProperties: false,
      required: ["sessionId", "messageId"],
      properties: {
        sessionId: { type: "string", description: `conversation of the entry with ${what}` },
        messageId: { type: "string", description: 'message of that row, which has the kind "user", the origin "person" and no sender' },
      },
    });
    const over = () => textResult("This run has ended; call nothing more.", undefined, true);
    api.registerTool({
      name: "record_fact",
      description: "Keep one lasting fact from the conversations in the message.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["scope", "text", "date", "source"],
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
          source: turn("the person's statement"),
        },
      },
      async execute(args, context) {
        if (ended) return over();
        try {
          const fact = parseFact(args);
          appendFileSync(output, `${JSON.stringify({ ...fact, source: personsTurn(args.source, given()) })}\n`, { mode: 0o600 });
          return textResult(`Kept (${++count}).`);
        } catch (error) {
          return refuse(args, error instanceof Error ? error.message : String(error), () => context.session.abort());
        }
      },
    });
    let agreements = { count: 0, bytes: 0 };
    const recorded = new Set<string>();
    api.registerTool({
      name: "record_agreement",
      description: "Record a rule of the person that also fits other work next week and is not among the agreements of the payload (new), or their complaint that the agent broke one that is (reaffirm). Not for orders that end with one task, pull request or date, nor for reminders.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["action", "date", "source"],
        properties: {
          action: { type: "string", enum: ["new", "reaffirm"] },
          id: { type: "string", description: "For reaffirm: the id of the agreement in the payload. Leave it out for new" },
          applies: { type: "string", enum: ["global", "project"], description: "For new: global for a way of working, wherever it was said; project only for what the person limits to this project or what exists only there" },
          text: { type: "string", description: "The rule, one imperative sentence of at most 240 characters that names no single task, pull request or date" },
          date: { type: "string", description: "YYYY-MM-DD" },
          source: turn("the person's rule or complaint"),
        },
      },
      async execute(args, context) {
        if (ended) return over();
        try {
          const payload = given();
          if (!payload.agreements) throw new Error("agreements are turned off.");
          const record = parseRecord(args, payload, new Map(payload.agreements.map((item) => [item.id, item.text])));
          const line = `${JSON.stringify(record)}\n`;
          if (recorded.has(line)) return textResult(`Recorded before; nothing was added (${agreements.count}).`);
          if (agreements.count >= recordLimits.count || agreements.bytes + Buffer.byteLength(line) > recordLimits.bytes) throw new Error(`one run records at most ${recordLimits.count} agreements.`);
          appendFileSync(agreementsFile(output), line, { mode: 0o600 });
          recorded.add(line);
          agreements = { count: agreements.count + 1, bytes: agreements.bytes + Buffer.byteLength(line) };
          return textResult(`Recorded (${agreements.count}).`);
        } catch (error) {
          return refuse(args, error instanceof Error ? error.message : String(error), () => context.session.abort());
        }
      },
    });
  },
};
