import { start as spawn } from "../lib.mjs";
import { readFileSync } from "node:fs";
import { check, equal, scriptLayer } from "../lib.mjs";

export function entries(world) {
  return world.sessionFiles().flatMap((file) =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  );
}
export function continues(world) {
  return entries(world).filter(
    (e) =>
      e.type === "custom_message" &&
      e.customType === "layer:numaru:numaru:goal-continue",
  );
}
export async function rpc(world, extra = []) {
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
      ...extra,
    ],
    { cwd: world.work, env: world.env(), stdio: "pipe" },
  );
  const events = [];
  const listeners = new Set();
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      events.push(event);
      for (const listener of listeners) listener(event);
    }
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const wait = (predicate, from = events.length) =>
    new Promise((resolve, reject) => {
      const existing = events.slice(from).find(predicate);
      if (existing) {
        resolve(existing);
        return;
      }
      const timer = setTimeout(() => {
        listeners.delete(listener);
        reject(
          new Error(
            `RPC event timeout: ${stderr}; ${JSON.stringify(events.slice(-5))}`,
          ),
        );
      }, 30000);
      const listener = (event) => {
        if (predicate(event)) {
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(event);
        }
      };
      listeners.add(listener);
    });
  let id = 0;
  const send = async (type, fields = {}) => {
    const key = `r${++id}`;
    const response = wait((e) => e.type === "response" && e.id === key);
    child.stdin.write(`${JSON.stringify({ type, id: key, ...fields })}\n`);
    const result = await response;
    check(result.success, JSON.stringify(result));
    return result;
  };
  return {
    child,
    events,
    wait,
    send,
    closed,
    async close() {
      child.stdin.end();
      await closed;
    },
  };
}

export default async function goalContinues(world) {
  world.script([
    {
      match: "start goal",
      times: 1,
      toolCalls: [
        { name: "goal_set", arguments: { objective: "Deliver the artifact" } },
        {
          name: "todo",
          arguments: { op: "append", items: ["Verify artifact"] },
        },
      ],
    },
    { onTool: "goal_set", text: "Work remains." },
    {
      match: "Continue toward the objective",
      toolCalls: [
        { name: "todo", arguments: { op: "done", item: "Verify artifact" } },
        { name: "goal_update", arguments: { state: "complete" } },
      ],
    },
    { onTool: "todo", text: "Delivered." },
  ]);
  const run = await world.ask("start goal");
  equal(run.code, 0, run.stderr);
  equal(continues(world).length, 1, "one goal continuation");
  check(
    continues(world)[0].content.includes("Verify artifact"),
    "goal nudge carries todo",
  );
  equal(
    entries(world).filter(
      (e) =>
        e.type === "custom_message" &&
        e.customType === "layer:numaru:numaru:todo-continue",
    ).length,
    0,
    "no duplicate todo nudge",
  );
}
