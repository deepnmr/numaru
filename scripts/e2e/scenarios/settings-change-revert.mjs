// settings_change on the real engine: the person confirms each change on the screen, a copy and a receipt are kept, a key of
// the guard is refused without a question, a "no" changes nothing, and /settings-revert takes the change back to the very bytes.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
import { call } from "./thread-talks.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  const file = join(world.agentDir(), "layer-data", "numaru", "settings.json");
  const backups = join(world.agentDir(), "layer-data", "numaru", "settings-backups");
  const original = readFileSync(file, "utf8");
  world.script([
    { match: "^find settings", toolCalls: [call("tool_search", { query: "change settings", limit: 5 })] },
    { onTool: "^tool_search", text: "found $RESULT" },
    { match: "^change nudges", toolCalls: [call("settings_change", { op: "edit", edits: [{ path: "todo.maxNudges", value: 7 }] })] },
    { match: "^change guard", toolCalls: [call("settings_change", { op: "edit", edits: [{ path: "guard.enabled", value: false }] })] },
    { onTool: "^settings_change", text: "result $RESULT" },
    { onTool: ".", text: "other $RESULT" },
    { text: "ok" },
  ]);
  const client = await rpc(world);
  const answer = (request, confirmed) => client.child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: request.id, confirmed })}\n`);
  const question = (from) => client.wait((event) => event.type === "extension_ui_request" && event.method === "confirm", from);
  const note = (from, words) => client.wait((event) => event.type === "extension_ui_request" && event.method === "notify" && String(event.message).includes(words), from);
  const settled = (from) => client.wait((event) => event.type === "agent_settled", from);
  const said = (from) => JSON.stringify(client.events.slice(from).filter((event) => event.type === "message_end"));
  try {
    let from = client.events.length;
    await client.send("prompt", { message: "find settings" });
    await settled(from);
    check(said(from).includes("settings_change"), "tool search found settings_change");

    from = client.events.length;
    await client.send("prompt", { message: "change nudges" });
    const asked = await question(from);
    check(String(asked.message).includes("todo.maxNudges: (default) -> 7"), `the question names the change: ${JSON.stringify(asked)}`);
    answer(asked, true);
    await settled(from);
    check(said(from).includes("receipt"), `a receipt was given: ${said(from).slice(-600)}`);
    equal(JSON.parse(readFileSync(file, "utf8")), { kibitzer: { enabled: false }, memory: { facts: { enabled: false } }, todo: { maxNudges: 7 } }, "the change is in the file");
    equal(readdirSync(backups).filter((name) => name.endsWith(".receipt.json")).length, 1, "one receipt is kept");
    const changed = readFileSync(file, "utf8");

    from = client.events.length;
    await client.send("prompt", { message: "change guard" });
    await settled(from);
    check(said(from).includes("cannot be changed by a tool"), `a key of the guard is refused: ${said(from).slice(-600)}`);
    check(!client.events.slice(from).some((event) => event.method === "confirm"), "nobody was asked about it");
    equal(readFileSync(file, "utf8"), changed, "the refused change wrote nothing");

    from = client.events.length;
    // The slash command replies only after its confirmation is answered.
    const reverting = client.send("prompt", { message: "/settings-revert" });
    const back = await question(from);
    check(String(back.message).includes("todo.maxNudges: 7 -> (default)"), `the question names what goes back: ${JSON.stringify(back)}`);
    answer(back, true);
    await reverting;
    await note(from, "Taken back: todo.maxNudges");
    equal(readFileSync(file, "utf8"), original, "the file is as it was, to the byte");
    equal(existsSync(backups) ? readdirSync(backups) : [], [], "the copy and the receipt are gone with it");

    from = client.events.length;
    await client.send("prompt", { message: "change nudges" });
    answer(await question(from), false);
    await settled(from);
    check(said(from).includes("the person said no"), `a no is told: ${said(from).slice(-600)}`);
    equal(readFileSync(file, "utf8"), original, "a no changes nothing");

    from = client.events.length;
    await client.send("prompt", { message: "/settings-revert" });
    await note(from, "no change of a tool was kept");
  } finally {
    await client.close();
  }
}
