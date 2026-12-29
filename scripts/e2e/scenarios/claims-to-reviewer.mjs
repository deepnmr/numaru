// A review asked for in a later run of the same session: the reviewer started with task gets the claim of the earlier
// answer that no check supported, read back from the session file.
import { check } from "../lib.mjs";

export default async function scenario(world) {
  world.script([
    { match: "^fix it$", text: "Fixed it. All tests pass." },
    { match: "^review it$", toolCalls: [{ name: "task", arguments: { tasks: [{ agent: "review", category: "review", prompt: "Judge the fix." }] } }] },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  world.settings({ kibitzer: { enabled: false }, claims: { nudge: true } });
  const work = await world.ask("fix it");
  check(work.code === 0, work.stderr);
  const review = await world.ask("review it", { args: ["--session", world.sessionFiles()[0]] });
  check(review.code === 0, review.stderr);
  const asked = world.modelLog().find((record) => record.kind === "request" && String(record.lastText).startsWith("Judge the fix."));
  check(asked !== undefined, "the reviewer was asked");
  check(asked.lastText.includes("<claim-receipt-flags>") && asked.lastText.includes('"All tests pass."'), asked.lastText);
}
