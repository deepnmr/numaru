// Sessions without a terminal. They run as `nmr` in RPC mode below a small program of their own (host.mjs), so that they
// outlive the session that made them.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Api, ModelRef } from "../contract.ts";
import { inheritedFlags, kibitzerRole, launchInvocation } from "../core/launch.ts";
import { ensurePrivateDir, isRecord } from "../core/private-files.ts";
import { gatewayDir } from "./db.ts";
import type { Info } from "./endpoint.ts";
import { Refusal } from "./errors.ts";
import { hostIdleMs, hostQuestionMs, hostStartMs, requestMs } from "./limits.ts";

const hostedVariable = "NUMARU_THREAD_HOSTED";
const skillsVariable = "NUMARU_THREAD_SKILLS";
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
  // The approval of all shell commands was given for one process. It does not pass to one that others can write to.
  const { command, args, env } = launchInvocation("off", process.argv, inheritedFlags().filter((flag) => flag !== "--yolo"));
  delete env[kibitzerRole];
  // The new session has no pane of its own and must not report as the one it was made in.
  for (const name of Object.keys(env)) if (name.startsWith("HERDR_")) delete env[name];
  env[hostedVariable] = "1";
  if (request.skills.length > 0) env[skillsVariable] = JSON.stringify(request.skills);
  const log = join(ensurePrivateDir(join(gatewayDir(request.agentDir), "hosts")), `${id}.log`);
  const out = openSync(log, "w", 0o600);
  const host = spawn(process.execPath, [fileURLToPath(new URL("./host.mjs", import.meta.url))], { cwd, env, detached: true, stdio: ["pipe", out, out] });
  closeSync(out);
  let ended = false;
  host.on("error", () => (ended = true));
  host.on("exit", () => (ended = true));
  host.stdin!.on("error", () => {});
  host.stdin!.end(
    JSON.stringify({
      command,
      args: [
        ...args,
        ...["--mode", "rpc", "--session-id", id],
        ...(request.name ? ["--name", request.name] : []),
        ...(request.model ? ["--model", `${request.model.provider}/${request.model.id}`] : []),
        ...(request.level ? ["--thinking", request.level] : []),
        ...(request.fork ? ["--fork", request.fork] : []),
      ],
      cwd,
      idleMs: Number(process.env[idleVariable]) || hostIdleMs,
      questionMs: hostQuestionMs,
    }),
  );
  host.unref();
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

const kept = Symbol.for("numaru.thread.hosted");
/** What this process was started for. Read once and taken out of the environment: programs it starts are no such sessions. */
export function hostedStart(): { skills: string[] } | undefined {
  const memory = globalThis as unknown as Record<symbol, { skills: string[] } | undefined>;
  if (process.env[hostedVariable]) {
    const skills: unknown = JSON.parse(process.env[skillsVariable] ?? "[]");
    memory[kept] = { skills: Array.isArray(skills) ? skills.filter((name): name is string => typeof name === "string") : [] };
    delete process.env[hostedVariable];
    delete process.env[skillsVariable];
  }
  return memory[kept];
}

/** The session's line to the program that carries it. */
export function createHostLine(api: Api, onClosed: (request: string) => void) {
  const open = new Map<string, (taken: boolean) => void>();
  let waiting: Info["waiting"] = [];
  api.registerRpc("thread.host", (params) => {
    if (!isRecord(params)) return null;
    if (Array.isArray(params.waiting)) waiting = params.waiting as Info["waiting"];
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
