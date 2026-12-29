import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import type { Launcher, ScreenBackend } from "./backend.ts";
import {
  decode,
  encode,
  lineLimit,
  type Op,
  type Reply,
  type Input,
  type StopReason,
  type Release,
} from "./wire.ts";
export const unreleased: Release = {
  stopped: false,
  released: false,
  remainingKeys: -1,
  remainingButtons: -1,
};
export function transport(
  launch: Launcher,
  onFault: (released: boolean) => void,
): ScreenBackend {
  const child = spawn(launch.file, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  async function finish() {
    const exited = new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        done();
      }, 150);
      child.once("close", () => {
        clearTimeout(timeout);
        done();
      });
    });
    child.stdin.end();
    await exited;
  }
  return streamBackend(
    child.stdin,
    child.stdout,
    finish,
    () => {
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        void finish();
      }
    },
    onFault,
    (fail) => {
      child.once("error", () => fail("HelperUnavailable"));
      child.once("exit", () => fail("EOF"));
    },
    launch.startupFailure,
  );
}

// Reuse the exact protocol, pulse, and stop handling for a verified local socket.
export function streamBackend(
  input: import("node:stream").Writable,
  output: import("node:stream").Readable,
  finish: () => Promise<void>,
  terminate: () => void,
  onFault: (released: boolean) => void,
  watch: (fail: (reason: string) => void) => void,
  startupFailure?: string,
): ScreenBackend {
  const sid = randomUUID();
  let seq = 0,
    epoch = 1,
    ended = false,
    buffer = Buffer.alloc(0),
    heartbeat: NodeJS.Timeout | undefined,
    stopping: Promise<Release> | undefined;
  const pending = new Map<
    number,
    { read: (s: string) => void; fail: (code: string) => void }
  >();
  function fail(code = "Protocol") {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    for (const p of pending.values()) p.fail(code);
    pending.clear();
    terminate();
    onFault(false);
  }
  watch((code) =>
    fail(code === "EOF" && startupFailure && seq === 1 ? startupFailure : code),
  );
  input.on("error", () => fail("EOF"));
  output.on("error", () => fail("EOF"));
  output.on("data", (b: Buffer) => {
    if (ended) return;
    try {
      buffer = Buffer.concat([buffer, b]);
      let at: number;
      while ((at = buffer.indexOf(10)) !== -1) {
        if (at > lineLimit) throw Error();
        const line = new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, at),
        );
        buffer = buffer.subarray(at + 1);
        const id = (JSON.parse(line) as { id: number }).id;
        const p = pending.get(id);
        if (!p) throw Error();
        p.read(line);
        pending.delete(id);
      }
      if (buffer.length > lineLimit) throw Error();
    } catch {
      fail();
    }
  });
  function send<K extends Op>(
    op: K,
    args: Input[K],
    ttl = 5000,
  ): Promise<Reply[K]> {
    return new Promise((resolve) => {
      const id = ++seq;
      const error = (code: string) =>
        resolve({
          ok: false,
          error: {
            code,
            reason: code,
            effect: op === "commit" ? "unknown" : "none",
          },
        } as Reply[K]);
      if (ended) return error("Stopped");
      let line: string;
      try {
        line = encode(op, args, sid, id, ttl);
      } catch {
        return error("Protocol");
      }
      // Timers run before input is read: after a stall of this process the answer may lie unread in the pipe.
      const timer = setTimeout(
        () => setImmediate(() => pending.has(id) && fail("Timeout")),
        ttl,
      );
      pending.set(id, {
        read: (s) => {
          const r = decode(s, op, sid, id);
          clearTimeout(timer);
          resolve(r);
        },
        fail: (code) => {
          clearTimeout(timer);
          error(code);
        },
      });
      input.write(line);
    });
  }
  let pulsing = false;
  function start() {
    heartbeat = setInterval(() => {
      if (pulsing || ended || stopping) return;
      pulsing = true;
      void send("pulse", { epoch }, 300).then((r) => {
        pulsing = false;
        if (!stopping && (!r.ok || !r.data.stopReady || r.data.epoch !== epoch))
          fail("PulseLost");
      });
    }, 100);
    heartbeat.unref();
  }
  function stop(reason: StopReason) {
    return (stopping ??= (async () => {
      clearInterval(heartbeat);
      const reply = await send("stop", { reason, epoch: ++epoch }, 750);
      ended = true;
      for (const p of pending.values()) p.fail("Stopped");
      pending.clear();
      await finish();
      return reply.ok ? reply.data : unreleased;
    })());
  }
  return {
    async request<K extends Op>(op: K, args: Input[K], signal: AbortSignal) {
      if (signal.aborted || stopping) throw Error("Stopped");
      const abort = () => {
        void stop("abort");
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        const r = await send(op, args);
        if (op === "hello" && r.ok && !ended && !stopping) start();
        return r;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
    stop,
    async close() {
      if (stopping || ended) {
        await stopping;
        return;
      }
      clearInterval(heartbeat);
      try {
        const r = await send("close", {}, 750);
        if (!r.ok || !r.data.released || !r.data.closed)
          throw Error("ReleaseUnknown");
      } catch (error) {
        throw Error("ReleaseUnknown", { cause: error });
      } finally {
        ended = true;
        await finish();
      }
    },
  };
}
