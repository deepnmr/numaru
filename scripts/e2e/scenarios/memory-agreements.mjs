// A correction in the conversation becomes an agreement on the real engine: the extraction of facts records it
// with the turn it came from, and the session's prompt shows the rule with its count.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export default async function scenario(world) {
  world.logFile = join(world.agentDir(), "model-log.jsonl");
  world.settings({
    kibitzer: { enabled: false },
    models: { categories: { quick: ["script/second"] } },
    memory: { facts: { debounceSettles: 1 }, reflection: { enabled: false }, dream: { enabled: false } },
  });
  world.script([
    {
      model: "second",
      match: '"agreements": \\[\\][\\s\\S]*?"conversation": "([^"]+)"[\\s\\S]*?"message": "([^"]+)"',
      times: 1,
      toolCalls: [{ name: "record_agreement", arguments: { action: "new", applies: "project", text: "Never push to main", date: "2026-03-04", source: { sessionId: "$1", messageId: "$2" } } }],
    },
    { model: "second", onTool: "record_agreement", text: "$RESULT" },
    { model: "second", text: "none" },
    { model: "main", text: "Understood." },
  ]);
  const agents = join(world.home, ".numaru", "memory", "agents");
  const file = () => {
    const [id] = existsSync(agents) ? readdirSync(agents) : [];
    const path = id && join(agents, id, "repo", "system", "agreements.md");
    return path && existsSync(path) ? readFileSync(path, "utf8") : "";
  };
  const client = await rpc(world);
  try {
    const turn = async (message) => {
      const from = client.events.length;
      await client.send("prompt", { message });
      await client.wait((event) => event.type === "agent_settled", from);
    };
    await turn("You pushed to main again, stop that");
    for (let i = 0; i < 160 && !file().includes("Never push to main"); i++) await new Promise((done) => setTimeout(done, 250));
    check(/^- \[project\] Never push to main <!-- id: [0-9a-f]{10}; by: agent; n: 0;/m.test(file()), `the agreement was taken, with no break counted: ${file()}`);
    check(/<!-- counted: [0-9a-f]{64} -->/.test(file()), "the turn it came from is on record");
    const results = world.modelLog().flatMap((row) => row.toolResults ?? []).filter(({ toolName }) => toolName === "record_agreement");
    check(results.length === 1 && results[0].text === "Recorded (1).", `the tool of the job took it: ${JSON.stringify(results)}`);
  } finally {
    await client.close();
  }
  // The prompt of a session stays as it began; the next session shows the rule with its count.
  const next = await rpc(world);
  try {
    const from = next.events.length;
    await next.send("prompt", { message: "Go on" });
    await next.wait((event) => event.type === "agent_settled", from);
  } finally {
    await next.close();
  }
  const prompts = world.modelLog().filter((row) => row.kind === "system").map((row) => row.systemPrompt ?? "");
  check(prompts.some((text) => text.includes("[project] [agent] [recorded x0] Never push to main") && !text.includes("counted:")), "the next prompt shows the rule and its count");
}
