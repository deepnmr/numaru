import { start as spawn } from "../lib.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, scriptLayer } from "../lib.mjs";

// Local RPC helper because the shared helper was not on main when this unit started.
export async function rpc(world, extraArgs = []) {
  if (!world.nmrPath) await world.link();
  const child = spawn(
    world.nmrPath,
    [
      "--layer",
      scriptLayer,
      ...extraArgs,
      "--trust-layer",
      "--mode",
      "rpc",
      "--model",
      "script/main",
    ],
    { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "pipe"] },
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
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const event = JSON.parse(line);
        events.push(event);
        for (const listener of listeners) listener(event);
      } catch {
        /* Non-JSON startup output is not a protocol record. */
      }
    }
  });
  const wait = (predicate, from = 0) => {
    const found = events.slice(from).find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(listener);
        reject(
          new Error(
            `RPC deadline: ${stderr.slice(-500)} events ${JSON.stringify(events.slice(-3))}`,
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
  };
  let counter = 0;
  const send = async (type, args = {}) => {
    const id = `request-${++counter}`;
    const response = wait(
      (event) => event.type === "response" && event.id === id,
    );
    child.stdin.write(`${JSON.stringify({ id, type, ...args })}\n`);
    const result = await response;
    check(result.success, `RPC ${type}: ${JSON.stringify(result)}`);
    return result;
  };
  const close = () =>
    new Promise((resolve) => {
      child.once("close", resolve);
      child.stdin.end();
    });
  await send("get_state");
  return { events, wait, send, close, child };
}
export const planText = `---\ntitle: Example\nstatus: draft\ncreated: 2026-01-01\n---\n\n## Goal\nProduce checked results\n\n## Steps\n1. First result exists\n2. Second result exists\n\n## Verification\n- First result: run check one\n- Second result: run check two\n`;
export function planRules(verdict = "APPROVE") {
  return [
    { match: "^Research facts", text: "research fact marker" },
    { match: "^Write a complete markdown plan", text: planText },
    { match: "^Judge the plan", text: verdict },
    { match: "^Review the plan and evidence", text: "PASS 1\nPASS 2" },
    {
      match: "Execute the steps",
      toolCalls: [{ name: "todo", arguments: { op: "done" } }],
      times: 1,
    },
    { onTool: "todo", text: "work finished" },
  ];
}
export function readPlan(world, slug = "example") {
  return readFileSync(
    join(world.work, ".numaru", "plans", `${slug}.md`),
    "utf8",
  );
}
export function ledger(world) {
  return readFileSync(join(world.work, ".numaru/ledger/example.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}
export default async function scenario(world) {
  world.settings({ todo: { continue: false } });
  world.script(planRules());
  const client = await rpc(world);
  try {
    await client.send("prompt", { message: "/plan example" });
    await client.wait((event) =>
      JSON.stringify(event).includes("Reviewed plan:"),
    );
    check(readPlan(world).includes("status: reviewed"), "plan reviewed");
    await client.send("prompt", { message: "/verify example" });
    await client.wait((event) =>
      JSON.stringify(event).includes("FAIL 2: no evidence recorded"),
    );
    check(
      ledger(world).some(
        (line) => line.text === "FAIL 2: no evidence recorded",
      ),
      "empty criterion cannot pass",
    );
    const from = client.events.length;
    await client.send("prompt", { message: "/work example" });
    await client.wait((event) => event.type === "agent_settled", from);
    check(readPlan(world).includes("status: in-progress"), "work status");
    const session = world
      .sessionFiles()
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    check(
      session.includes("First result exists") &&
        session.includes("Second result exists"),
      "todo steps persisted",
    );
    world.script([
      {
        match: "^record evidence",
        toolCalls: [1, 2].map((criterion) => ({
          name: "evidence",
          arguments: {
            plan: "example",
            criterion,
            kind: "command",
            command: `check ${criterion}`,
            exitCode: 0,
          },
        })),
      },
      { onTool: "evidence", text: "recorded" },
      ...planRules(),
    ]);
    const evidenceFrom = client.events.length;
    await client.send("prompt", { message: "record evidence" });
    await client.wait((event) => event.type === "agent_settled", evidenceFrom);
    const verifyFrom = client.events.length;
    await client.send("prompt", { message: "/verify example" });
    await client.wait(
      (event) => JSON.stringify(event).includes("PASS 1\\nPASS 2"),
      verifyFrom,
    );
    check(readPlan(world).includes("status: done"), "plan done with evidence");
    equal(
      ledger(world)
        .slice(-2)
        .map((line) => line.text),
      ["PASS 1", "PASS 2"],
      "criterion verdicts",
    );
  } finally {
    await client.close();
  }
}
