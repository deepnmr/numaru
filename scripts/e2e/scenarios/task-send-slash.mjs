// A message to a running helper of the task tool that begins with a slash reaches it as written (corvus7 1-B 3). The
// engine steers it into the helper's turn, where a command of that session would be refused and the message lost, and a
// prompt template would take its place; a helper of the engine loads no extensions, templates or skills of the person,
// so neither can happen. A level 2 layer drives numaru's delegate service; the scripted model logs what the helper got.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

const probe = `export default function setup(api) {
  const numaru = api.use("numaru");
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  api.registerTool({
    name: "send_slash",
    description: "Sends slash messages to a running helper.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      const delegate = numaru.delegate;
      const id = delegate.start({ prompt: "child slash", title: "slash" });
      while (delegate.status(id)?.state !== "running") await pause(20);
      // The helper's first tool call runs for two seconds; its turn streams meanwhile.
      await pause(800);
      const sent = ["/tmpl at this", "/cmd now", "/skill:none please"].map((text) => delegate.send(id, text));
      while (["queued", "running"].includes(delegate.status(id)?.state)) await pause(20);
      const result = { sent, state: delegate.status(id)?.state };
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
`;

const command = `export default function (pi) {
  pi.registerCommand("cmd", { description: "A command of the person", handler: async () => {} });
}
`;

export default async function sendSlash(world) {
  const dir = join(world.root, "slash-probe");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "layer.json"), JSON.stringify({ name: "slash-probe", version: "0.1.0", level: 2, engine: "^1.4.0", requires: { numaru: ">=0.1.0" }, main: "index.mjs" }));
  writeFileSync(join(dir, "index.mjs"), probe);
  for (const sub of ["prompts", "extensions"]) mkdirSync(join(world.agentDir(), sub), { recursive: true, mode: 0o700 });
  writeFileSync(join(world.agentDir(), "prompts", "tmpl.md"), "TEMPLATE-BODY $@\n");
  writeFileSync(join(world.agentDir(), "extensions", "cmd.ts"), command);
  world.script([
    { match: "^child slash$", times: 1, toolCalls: [{ name: "bash", arguments: { command: "sleep 2" } }] },
    { match: "^slash$", times: 1, toolCalls: [{ name: "send_slash", arguments: {} }] },
    { onTool: "^send_slash$", text: "$RESULT" },
    { text: "child heard" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  const run = await world.ask("slash", { args: ["--layer", dir, "--trust-layer", "--"], timeoutMs: 120_000 });
  check(run.code === 0, run.stderr.slice(-2000));
  const call = run.events.find((event) => event.type === "tool_execution_end" && event.toolName === "send_slash");
  check(call && !call.isError, `${JSON.stringify(call ?? null).slice(0, 2000)} ${run.stderr.slice(-1500)}`);
  check(call.result.details.sent.every(Boolean), `every message was taken: ${JSON.stringify(call.result.details)}`);
  const requests = world.modelLog().filter((record) => record.kind === "request");
  // Steered into the run, the first message rides on the request that carries the result of the helper's tool.
  const helper = requests.filter((record) => ["child slash", "/tmpl at this"].includes(record.lastText));
  check(helper.map((record) => [record.lastText, record.turn]).join() === "child slash,1,/tmpl at this,2", `the message came into the helper's running turn: ${JSON.stringify(helper).slice(0, 800)}`);
  const said = JSON.stringify(requests.map((record) => record.lastText));
  check(!said.includes("TEMPLATE-BODY"), `no template took the place of the message: ${said.slice(0, 1500)}`);
  for (const text of ["/tmpl at this", "/cmd now"]) check(said.includes(text), `the helper read "${text}" as text: ${said.slice(0, 1500)}`);
}
