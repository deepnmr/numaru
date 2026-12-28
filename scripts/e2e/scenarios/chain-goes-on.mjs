// The model list of a category goes on after a model that is not served and after a request too large for the model, but
// asks no second model of a provider whose login was refused. A level behind a model reaches a graph node.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

const call = (name, args) => ({ name, arguments: args });
const files = (folder) => (existsSync(folder) ? readdirSync(folder, { recursive: true }).map((name) => join(folder, String(name))) : []);

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, models: { categories: { custom: ["script/main", "script/second:low"], node: ["script/main", "script/third:low"] } } });
  const run = async (error) => {
    world.script([
      { match: "^child$", model: "main", error },
      { match: "^child$", model: "second", text: "second did it" },
      { match: "^parent", toolCalls: [call("task", { tasks: [{ prompt: "child", category: "custom" }] })] },
      { onTool: "^task$", text: "$RESULT" },
    ]);
    const { code, answer, stderr } = await world.ask("parent");
    equal(code, 0, `exit: ${stderr.slice(-300)}`);
    return JSON.parse(answer)[0];
  };
  for (const [error, reason] of [
    [{ status: 404, message: '404 {"error":{"code":"model_not_found","message":"The model `main` does not exist"}}' }, "model_not_found"],
    [{ status: 400, message: "400 prompt is too long: 250000 tokens > 200000 maximum" }, "context_too_small"],
  ]) {
    const outcome = await run(error);
    equal([outcome.state, outcome.text, outcome.answered], ["completed", "second did it", { provider: "script", id: "second" }], reason);
    equal(outcome.attempts.map((attempt) => attempt.reason ?? null), [reason, null], "attempts");
  }
  const refused = await run({ status: 401, message: "401 invalid api key" });
  equal(refused.state, "failed", "nobody else can answer");
  check(refused.attempts[1].error.startsWith("Not tried"), JSON.stringify(refused.attempts));

  world.script([
    { match: "draw", times: 1, toolCalls: [call("workflow", { action: "start", definition: { key: "k", name: "Level", nodes: [{ id: "one", category: "node", prompt: "node" }] } })] },
    { onTool: "workflow", times: 1, toolCalls: [call("bash", { command: "sleep 8" })] },
    { match: "^node$", model: "main", error: { status: 404, message: "model_not_found" } },
    { match: "^node$", model: "third", text: "node done" },
    { onTool: ".", text: "main done" },
    { text: "main heard it" },
  ]);
  equal((await world.ask("draw")).code, 0, "exit");
  const sessions = files(join(world.home, ".numaru")).filter((file) => file.includes("w-") && file.endsWith(".jsonl"));
  const entries = sessions.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  check(entries.some((entry) => entry.type === "thinking_level_change" && entry.thinkingLevel === "low"), `level of the worker: ${sessions.length} sessions, ${JSON.stringify(entries).slice(0, 800)}`);
}
