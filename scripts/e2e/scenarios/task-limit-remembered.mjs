// A usage limit that one task of the session ran into is not asked again by the next task: it starts on the next
// model of its chain and says why.
import { check, equal } from "../lib.mjs";

export default async function (world) {
  world.settings({ kibitzer: { enabled: false }, models: { categories: { custom: ["script/second", "script/main"] } } });
  world.script([
    { model: "second", error: { status: 429, message: "429 You have reached the usage limit of model second. Resets at 2099-01-01T00:00:00Z" } },
    { match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "first child", category: "custom" }] } }] },
    { onTool: "^task$", times: 1, toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "second child", category: "custom" }] } }] },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const [outcome] = JSON.parse(run.answer);
  equal([outcome.state, outcome.answered?.id, outcome.fallback], ["completed", "main", true], "the second task answered");
  check(outcome.attempts[0]?.model.id === "second" && outcome.attempts[0].error.includes("an earlier task of this session") && outcome.attempts[0].error.includes("2099-01-01T00:00:00.000Z"), JSON.stringify(outcome.attempts));
  const asked = world.modelLog().filter((record) => record.kind === "request" && record.model === "second").map((record) => record.lastText);
  equal(asked, ["first child"], "only the first task asked the spent model");
}
