// Test-only JSONL client. Every wait subscribes before the command that causes it.
import { start as spawn } from "../../lib.mjs";
import { once } from "node:events";
import { scriptLayer } from "../../lib.mjs";

export async function rpc(world, args = []) {
  if (!world.nmrPath) await world.link();
  const child = spawn(
    world.nmrPath,
    [
      "--layer",
      scriptLayer,
      "--trust-layer",
      "--mode",
      "rpc",
      "--model",
      "script/main",
      ...args,
    ],
    { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "pipe"] },
  );
  const events = [];
  const listeners = new Set();
  let stderr = "";
  let pending = "";
  let counter = 0;
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    pending += chunk;
    let end = pending.indexOf("\n");
    while (end !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.startsWith("{")) {
        const event = JSON.parse(line);
        events.push(event);
        for (const listener of [...listeners]) listener(event);
      }
      end = pending.indexOf("\n");
    }
  });
  const wait = (predicate, timeout = 20000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `RPC event timeout: ${stderr}\n${JSON.stringify(events.slice(-3))}`,
          ),
        );
      }, timeout);
      const closed = () => {
        cleanup();
        reject(new Error(`RPC exited: ${stderr}`));
      };
      const listener = (event) => {
        if (predicate(event)) {
          cleanup();
          resolve(event);
        }
      };
      function cleanup() {
        clearTimeout(timer);
        listeners.delete(listener);
        child.off("close", closed);
      }
      listeners.add(listener);
      child.once("close", closed);
    });
  const send = async (type, fields = {}) => {
    const id = `rpc-${++counter}`;
    const result = wait(
      (event) => event.type === "response" && event.id === id,
    );
    if (!child.stdin.write(`${JSON.stringify({ type, id, ...fields })}\n`))
      await once(child.stdin, "drain");
    const response = await result;
    if (!response.success) throw new Error(JSON.stringify(response));
    return response.data;
  };
  return {
    child,
    events,
    wait,
    send,
    async turn(message) {
      const settled = wait((event) => event.type === "agent_settled");
      await send("prompt", { message });
      await settled;
    },
    async close() {
      if (child.exitCode !== null) return;
      const exited = once(child, "close");
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}
