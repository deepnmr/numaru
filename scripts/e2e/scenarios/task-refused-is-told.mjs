// A background task that cannot be started leaves only an id behind, so the session must hear of it like of any other end.
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false } });
  world.script([
    { match: "^twin$", text: "TWIN-RESULT" },
    { match: "^two of one name$", times: 1, toolCalls: [{ name: "task", arguments: { background: true, tasks: [{ name: "same", prompt: "twin" }, { name: "same", prompt: "twin" }] } }] },
    { onTool: "^task$", text: "handed out" },
    { text: "heard it" },
  ]);
  const client = await rpc(world);
  const seen = [];
  try {
    await client.send("prompt", { message: "two of one name" });
    for (const what of ["Live task name already exists: same", "TWIN-RESULT"]) {
      await client.wait((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes(what));
      seen.push(what);
    }
  } finally {
    await client.close();
  }
  equal(seen.length, 2, "both ends were told");
  check(world.modelLog().filter((row) => row.kind === "request" && row.lastText === "twin").length === 1, "only one of them ran");
}
