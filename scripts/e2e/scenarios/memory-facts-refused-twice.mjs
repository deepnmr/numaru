// A fact extraction whose model sends a refused call again ends at the second refusal, and what it kept is committed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const bad = { name: "record_fact", arguments: { scope: "project", text: "Deploys happen on Fridays", date: "someday", source: { sessionId: "s", messageId: "m" } } };

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } }, memory: { facts: { debounceSettles: 1 }, reflection: { enabled: false }, dream: { enabled: false } } });
  world.script([
    { model: "second", match: '"primaryHuman"[\\s\\S]*?"conversation": "([^"]+)"[\\s\\S]*?"message": "([^"]+)"', times: 1, toolCalls: [{ name: "record_fact", arguments: { scope: "project", text: "Deploys happen on Tuesdays", date: "2026-01-05", source: { sessionId: "$1", messageId: "$2" } } }, bad] },
    { model: "second", onTool: "record_fact", toolCalls: [bad] },
    { model: "main", text: "Noted." },
  ]);
  const agents = join(world.home, ".numaru", "memory", "agents");
  const client = await rpc(world);
  const started = Date.now();
  let repo;
  try {
    const from = client.events.length;
    await client.send("prompt", { message: "We deploy on Tuesdays" });
    await client.wait((event) => event.type === "agent_settled", from);
    for (let i = 0; i < 240 && !(repo && existsSync(join(repo, "notes", "facts", "2026-01.md"))); i++) {
      const [id] = existsSync(agents) ? readdirSync(agents) : [];
      repo = id && join(agents, id, "repo");
      await new Promise((done) => setTimeout(done, 250));
    }
  } finally {
    await client.close();
  }
  check(repo && existsSync(join(repo, "notes", "facts", "2026-01.md")), "the fact that was kept is committed");
  check(readFileSync(join(repo, "notes", "facts", "2026-01.md"), "utf8").includes("Deploys happen on Tuesdays"), "with its text");
  const calls = world.modelLog().filter((row) => row.kind === "request" && row.model === "second").flatMap((row) => row.toolResults ?? []).filter(({ toolName }) => toolName === "record_fact");
  // The second refusal stops the run before the model is asked again, so it sees two results.
  equal(calls.map(({ text }) => text.slice(0, 12)), ["Kept (1).", "Not kept: da"], "one kept, the bad call refused once and then the run ended");
  check(Date.now() - started < 60_000, "long before the time limit");
}
