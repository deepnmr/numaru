import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { start as spawn } from "../lib.mjs";
import { scriptLayer } from "../lib.mjs";

export async function live(world, session, extraArgs = []) {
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
      ...(session ? ["--session", session] : []),
      ...extraArgs,
    ],
    { cwd: world.work, env: world.env(), stdio: "pipe" },
  );
  const events = [];
  const waiters = new Set();
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        events.push(JSON.parse(line));
      } catch {
        continue;
      }
      for (const wake of waiters) wake();
    }
  });
  const closed = new Promise((finish) => child.on("close", finish));
  return {
    child,
    events,
    send(message) {
      child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`);
    },
    async until(predicate) {
      if (predicate(events)) return;
      await new Promise((finish, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(wake);
          reject(
            new Error(
              `RPC condition timed out: ${stderr.slice(-500)}; events ${JSON.stringify(events).slice(-1200)}`,
            ),
          );
        }, 12000);
        const wake = () => {
          if (predicate(events)) {
            clearTimeout(timer);
            waiters.delete(wake);
            finish();
          }
        };
        waiters.add(wake);
      });
    },
    async close() {
      child.stdin.end();
      await closed;
    },
  };
}

export default async function completion(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [{ tool: "bash", action: "allow", match: "*" }],
      },
    }),
  );
  world.script([
    {
      match: "start background",
      times: 1,
      toolCalls: [
        { name: "bg_run", arguments: { command: "sleep 1; echo MARK-DONE" } },
      ],
    },
    { onTool: "bg_run", text: "Started." },
    { text: "Completion received." },
  ]);
  const run = await live(world);
  try {
    run.send("start background");
    await run.until((events) =>
      events.some(
        (entry) =>
          entry.type === "message_end" &&
          JSON.stringify(entry).includes("Completion received."),
      ),
    );
    const entries = world
      .sessionFiles()
      .flatMap((file) =>
        readFileSync(file, "utf8").trim().split("\n").map(JSON.parse),
      );
    const deliveries = entries.filter(
      (entry) =>
        entry.type === "custom_message" &&
        JSON.stringify(entry).includes("exit code 0") &&
        JSON.stringify(entry).includes("MARK-DONE"),
    );
    equal(deliveries.length, 1, "one completion with exit code and marker");
    check(
      world
        .modelLog()
        .some(
          (entry) =>
            entry.kind === "request" &&
            JSON.stringify(entry).includes("MARK-DONE"),
        ),
      "completion reaches next model request",
    );
  } finally {
    await run.close();
  }
}
