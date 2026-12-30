// The resident Kibitzer searches the project although the permission preset is installed. The files a rule closes are
// left out of the result, and reading one is refused.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export default async function scenario(world) {
  const dir = join(world.home, ".numaru", "memory", "global");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(dir, "rebase-rule.md"),
    `---\nname: "rebase-rule"\ndescription: "Rebase of a shared worktree lost edits"\nupdatedAt: "2026-01-01T00:00:00.000Z"\n---\nBody.`,
    { mode: 0o600 },
  );
  const file = join(world.agentDir(), "engine.json");
  let config = {};
  try {
    config = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // No settings of the engine yet.
  }
  const { presetRules } = await import("../../../src/guard/preset.ts");
  config.permissions = { rules: [...presetRules(), { tool: "read", match: "*/closed/*", action: "deny" }] };
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  mkdirSync(join(world.work, "closed"));
  writeFileSync(join(world.work, "plain.txt"), "NEEDLE plain");
  writeFileSync(join(world.work, "closed", "plan.txt"), "NEEDLE closed");
  world.settings({ models: { categories: { quick: ["script/second"] } }, memory: { recall: false } });
  world.script([
    {
      model: "second",
      match: 'name="rebase-rule"',
      times: 1,
      toolCalls: [
        { name: "project_search", arguments: { pattern: "NEEDLE" } },
        { name: "read", arguments: { path: "closed/plan.txt" } },
      ],
    },
    { model: "second", onTool: ".", text: "silent" },
    { model: "second", text: "silent" },
    { model: "main", match: "rebase the worktree", times: 1, toolCalls: [{ name: "bash", arguments: { command: "sleep 4" } }] },
    { model: "main", onTool: "bash", text: "finished" },
  ]);
  const client = await rpc(world);
  const results = () => world.modelLog().filter((row) => row.kind === "request" && row.model === "second").flatMap((row) => row.toolResults ?? []);
  try {
    const from = client.events.length;
    await client.send("prompt", { message: "Please rebase the worktree" });
    await client.wait((event) => event.type === "agent_settled", from);
    for (let i = 0; i < 40 && results().length < 2; i++) await wait(250);
  } finally {
    await client.close();
  }
  const text = (name) => results().find(({ toolName }) => toolName === name)?.text;
  equal(text("project_search"), "plain.txt:1: NEEDLE plain", "the search answers without the closed file");
  check(/Permission denied/.test(text("read") ?? ""), `reading the closed file is refused: ${text("read")}`);
}
