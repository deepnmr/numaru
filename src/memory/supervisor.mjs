// Runs one background job to its end, also when the session that started it is gone.
// node supervisor.mjs <spec.json>: tries the models in turn, keeps the time limit, and leaves outcome.json behind.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { openSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.umask(0o077);
const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const file = (name) => join(spec.dir, name);
const publish = (name, value) => {
  writeFileSync(file(`${name}.tmp`), JSON.stringify(value), { mode: 0o600 });
  renameSync(file(`${name}.tmp`), file(name));
};
const windows = process.platform === "win32";
let current;
function stop(signal) {
  if (current?.pid === undefined || current.exitCode !== null || current.signalCode !== null) return;
  if (windows) {
    if (signal === "SIGKILL") spawn("taskkill", ["/pid", String(current.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else current.kill();
    return;
  }
  try {
    // The whole group: a shell the job started must not outlive it.
    process.kill(-current.pid, signal);
  } catch {
    // Already gone.
  }
}
let timedOut = false;
setTimeout(() => {
  timedOut = true;
  stop("SIGTERM");
  setTimeout(() => stop("SIGKILL"), spec.graceMs).unref();
}, Math.max(0, spec.deadlineAt - Date.now())).unref();
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
  process.on(signal, () => {
    stop("SIGKILL");
    process.exit(1);
  });

const attempt = ({ command, args }, proof) =>
  new Promise((done) => {
    const out = openSync(file("stdout.log"), "w", 0o600);
    const err = openSync(file("stderr.log"), "w", 0o600);
    current = spawn(command, args, {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env, NUMARU_MEMORY_PROOF: proof },
      stdio: ["ignore", out, err],
      detached: !windows,
      windowsHide: true,
    });
    closeSync(out);
    closeSync(err);
    current.on("error", (error) => {
      writeFileSync(file("stderr.log"), error.message);
      done({ code: 127, signal: null });
    });
    current.on("exit", (code, signal) => {
      stop("SIGKILL");
      done({ code, signal });
    });
  });

const blocked = new RegExp(spec.blocked, "i");
let result;
let model;
let proof;
for (const [index, candidate] of spec.attempts.entries()) {
  model = candidate.model;
  proof = randomUUID();
  // What an earlier attempt left does not say that this one has its limits.
  if (spec.guard) rmSync(spec.guard, { force: true });
  result = await attempt(candidate, proof);
  if (result.code === 0 || timedOut || index === spec.attempts.length - 1) break;
  if (!blocked.test(readFileSync(file("stderr.log"), "utf8"))) break;
}
// The worktree tells this run from an earlier one under the same id.
publish("outcome.json", { ...result, timedOut, model, proof, worktree: spec.cwd, finishedAt: new Date().toISOString() });
