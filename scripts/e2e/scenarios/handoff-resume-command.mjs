import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./goal-continues.mjs";

export default async function handoffResume(world) {
  const client = await rpc(world);
  let state;
  try {
    const saved = client.wait((e) => e.type === "agent_settled");
    await client.send("prompt", { message: "Initialize handoff session." });
    await saved;
    state = (await client.send("get_state")).data;
    await client.send("prompt", { message: "/handoff" });
  } finally {
    await client.close();
  }
  const dir = join(world.work, ".numaru/handoff");
  const body = readFileSync(join(dir, readdirSync(dir)[0]), "utf8");
  const line = body.split("\n").find((row) => row.startsWith("nmr --session "));
  check(line, "handoff contains product resume command");
  const sessionId = line.slice("nmr --session ".length);
  equal(sessionId, state.sessionId, "resume command names current session");
  world.script([{ text: "Resumed handoff." }]);
  const run = await world.nmr([
    ...line.split(" ").slice(1),
    "--print",
    "--mode",
    "json",
    "--layer",
    (await import("../lib.mjs")).scriptLayer,
    "--trust-layer",
    "--model",
    "script/main",
    "resume handoff",
  ]);
  equal(run.code, 0, run.stderr);
  equal(world.sessionFiles().length, 1, "resume reused the session");
}
