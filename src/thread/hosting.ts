// Sessions without a terminal. They run as `nmr` in RPC mode below a small program of their own (host.mjs), so that they
// outlive the session that made them.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Api, ModelRef } from "../contract.ts";
import { inheritedFlags, kibitzerRole, launchInvocation, memoryRole, workerRole } from "../core/launch.ts";
import { ensurePrivateDir, isRecord } from "../core/private-files.ts";
import { gatewayDir } from "./db.ts";
import type { Info } from "./endpoint.ts";
import { Refusal } from "./errors.ts";
import { hostIdleMs, hostQuestionMs, hostStartMs, requestMs } from "./limits.ts";

const hostedVariable = "NUMARU_THREAD_HOSTED";
const skillsVariable = "NUMARU_THREAD_SKILLS";
const openerVariable = "NUMARU_THREAD_OPENED_BY";
/** Shorter idle time, for tests. */
const idleVariable = "NUMARU_THREAD_IDLE_MS";

export interface HostedRequest {
  agentDir: string;
  cwd: string;
  name: string | undefined;
  /** Session file to continue from as a copy. */
  fork: string | undefined;
  model: ModelRef | undefined;
  /** Thinking level it starts with. */
  level: string | undefined;
  skills: readonly string[];
  /** The session that opens it. */
  openedBy: string | undefined;
}

/** How a session without a terminal is started: what this process would run. `env` names only the product layers. */
export interface Launch {
  command: string;
  args: string[];
  env: Record<string, string>;
}
const launchVariables = ["MITDOL_PRODUCT_LAYER", "MITDOL_PRODUCT_LAYERS", "MITDOL_CODING_AGENT_DIR"];
function invocation(): { launch: Launch; env: NodeJS.ProcessEnv } {
  // The approval of all shell commands was given for one process. It does not pass to one that others can write to.
  const { command, args, env } = launchInvocation("off", process.argv, inheritedFlags().filter((flag) => flag !== "--yolo"));
  const named = Object.fromEntries(launchVariables.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]!]])));
  return { launch: { command, args, env: named }, env };
}
/** How this process would start a session like itself; undefined when it cannot tell. */
export function ownLaunch(): Launch | undefined {
  try {
    return invocation().launch;
  } catch {
    return undefined;
  }
}

function spawnHost(launch: Launch, base: NodeJS.ProcessEnv, order: { id: string; agentDir: string; cwd: string; args: string[]; skills: readonly string[]; openedBy?: string | undefined }) {
  const env: NodeJS.ProcessEnv = { ...base, ...launch.env };
  // A helper's shell may send the message or ask for the session; the session is no helper of anybody.
  for (const role of [kibitzerRole, workerRole, memoryRole]) delete env[role];
  // The new session has no pane of its own and must not report as the one it was made in.
  for (const name of Object.keys(env)) if (name.startsWith("HERDR_")) delete env[name];
  env[hostedVariable] = "1";
  if (order.skills.length > 0) env[skillsVariable] = JSON.stringify(order.skills);
  if (order.openedBy !== undefined) env[openerVariable] = order.openedBy;
  else delete env[openerVariable];
  const log = join(ensurePrivateDir(join(gatewayDir(order.agentDir), "hosts")), `${order.id}.log`);
  const out = openSync(log, "w", 0o600);
  const host = spawn(process.execPath, [fileURLToPath(new URL("./host.mjs", import.meta.url))], { cwd: order.cwd, env, detached: true, stdio: ["pipe", out, out] });
  closeSync(out);
  host.stdin!.on("error", () => {});
  host.stdin!.end(
    JSON.stringify({
      command: launch.command,
      args: [...launch.args, ...["--mode", "rpc", "--session-id", order.id], ...order.args],
      cwd: order.cwd,
      idleMs: Number(process.env[idleVariable]) || hostIdleMs,
      questionMs: hostQuestionMs,
    }),
  );
  host.unref();
  return { host, log };
}

/** Starts a session and returns its id once `up` says that it can be reached. */
export async function startHosted(request: HostedRequest, up: (id: string) => Promise<boolean>): Promise<string> {
  let cwd: string;
  try {
    cwd = realpathSync(resolve(request.cwd));
    if (!statSync(cwd).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new Refusal("invalid_arguments", `There is no folder ${request.cwd}.`);
  }
  const id = randomUUID();
  const { launch, env } = invocation();
  const args = [
    ...(request.name ? ["--name", request.name] : []),
    ...(request.model ? ["--model", `${request.model.provider}/${request.model.id}`] : []),
    ...(request.level ? ["--thinking", request.level] : []),
    ...(request.fork ? ["--fork", request.fork] : []),
  ];
  const { host, log } = spawnHost(launch, env, { id, agentDir: request.agentDir, cwd, args, skills: request.skills, openedBy: request.openedBy });
  let ended = false;
  host.on("error", () => (ended = true));
  host.on("exit", () => (ended = true));
  for (const until = Date.now() + hostStartMs; Date.now() < until && !ended; ) {
    await new Promise((done) => setTimeout(done, 150));
    if (await up(id)) {
      rmSync(log, { force: true });
      return id;
    }
  }
  if (!ended) host.kill("SIGTERM");
  throw new Refusal("host_unavailable", `The new session did not start. ${readFileSync(log, "utf8").trim().slice(-600)}`.trim(), undefined, "Check the message, then try again.");
}

export interface WakeOrder {
  agentDir: string;
  id: string;
  cwd: string;
  launch: Launch;
}
/** Opens a saved session without a terminal again, the way it was started before. It finds its messages by itself. */
export function wakeHosted(order: WakeOrder): void {
  const base = { ...process.env };
  delete base.MITDOL_OPENED_SESSION;
  delete base.MITDOL_OPENED_SESSION_TOKEN_FD;
  const { host } = spawnHost(order.launch, base, { id: order.id, agentDir: order.agentDir, cwd: order.cwd, args: [], skills: [] });
  host.on("error", () => {});
}

const kept = Symbol.for("numaru.thread.hosted");
/** What this process was started for. Read once and taken out of the environment: programs it starts are no such sessions. */
export function hostedStart(): { skills: string[]; openedBy: string | undefined } | undefined {
  const memory = globalThis as unknown as Record<symbol, { skills: string[]; openedBy: string | undefined } | undefined>;
  if (process.env[hostedVariable]) {
    const skills: unknown = JSON.parse(process.env[skillsVariable] ?? "[]");
    memory[kept] = { skills: Array.isArray(skills) ? skills.filter((name): name is string => typeof name === "string") : [], openedBy: process.env[openerVariable] || undefined };
    delete process.env[openerVariable];
    delete process.env[hostedVariable];
    delete process.env[skillsVariable];
  }
  return memory[kept];
}

/** The session's line to the program that carries it. */
export function createHostLine(api: Api, onClosed: (request: string) => void) {
  const open = new Map<string, (taken: boolean) => void>();
  let waiting: Info["waiting"] = [];
  const watching = new Set<() => void>();
  api.registerRpc("thread.host", (params) => {
    if (!isRecord(params)) return null;
    if (Array.isArray(params.waiting)) {
      waiting = params.waiting as Info["waiting"];
      for (const changed of watching) changed();
    }
    if (typeof params.closed === "string") onClosed(params.closed);
    if (isRecord(params.reply)) {
      const id = String(params.reply.id);
      open.get(id)?.(params.reply.taken === true);
      open.delete(id);
    }
    return null;
  });
  return {
    waiting: () => waiting,
    onWaiting: (changed: () => void) => void watching.add(changed),
    /** Ends the session: the program that carries it closes it as it does after a long rest. */
    stop: () => api.emit("thread_host", { stop: true }),
    /** Hands over an answer. False when the question was closed before. */
    answer(answer: { request_id: string; value?: string; confirmed?: boolean; cancelled?: true }): Promise<boolean> {
      const id = randomUUID();
      return new Promise((done, failed) => {
        const timer = setTimeout(() => {
          open.delete(id);
          failed(new Error("The program that carries this session does not answer."));
        }, requestMs / 2);
        open.set(id, (taken) => {
          clearTimeout(timer);
          done(taken);
        });
        api.emit("thread_host", { id, answer });
      });
    },
  };
}
export type HostLine = ReturnType<typeof createHostLine>;

/** What starts a session again; a test puts a stand-in here. */
export const hostStarter = { wake: wakeHosted };
/** Reads a launch that the store keeps. Undefined for anything that is not one. */
export function readLaunch(value: string | null): Launch | undefined {
  try {
    const launch: unknown = JSON.parse(value ?? "");
    if (!isRecord(launch) || typeof launch.command !== "string" || !Array.isArray(launch.args) || !launch.args.every((arg) => typeof arg === "string") || !isRecord(launch.env)) return undefined;
    const env = Object.fromEntries(Object.entries(launch.env).filter(([name, item]) => launchVariables.includes(name) && typeof item === "string")) as Record<string, string>;
    return { command: launch.command, args: launch.args as string[], env };
  } catch {
    return undefined;
  }
}
