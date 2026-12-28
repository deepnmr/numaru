// Without a screen a question for approval forbids what it asks about, even when the call says that no answer is needed.
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  const questions = [{ header: "Approval", question: "Delete the old data?", options: [{ label: "Approve" }, { label: "Keep it" }] }];
  world.script([
    { match: "^clean up", times: 1, toolCalls: [{ name: "ask", arguments: { questions, required: false } }] },
    { onTool: "ask", text: "left alone" },
  ]);
  const run = await world.ask("clean up");
  equal([run.code, run.answer], [0, "left alone"], "the run goes on");
  const result = world.modelLog().flatMap((row) => row.toolResults ?? []).find(({ toolName }) => toolName === "ask");
  check(result?.isError === true && result.text.includes("Do not take the action"), JSON.stringify(result));
}
