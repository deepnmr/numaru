// The resident Kibitzer on the real engine: five read-only tools, one process for the session, a note brought up
// while a tool of the main session is still running, and no process left afterwards.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** Children of the nmr process this scenario started. Their command line is no help: the engine renames itself. */
function workers(parent) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
  return rows.filter(([, ppid]) => ppid === parent).map(([pid]) => pid);
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export default async function scenario(world) {
  const dir = join(world.home, ".numaru", "memory", "global");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [name, description] of [
    ["rebase-rule", "Rebase of a shared worktree lost edits"],
    ["signing-step", "Certificates expire in the signing step"],
  ])
    writeFileSync(
      join(dir, `${name}.md`),
      `---\nname: "${name}"\ndescription: "${description}"\nupdatedAt: "2026-01-01T00:00:00.000Z"\n---\n${description}.`,
      { mode: 0o600 },
    );
  // The notes the memory itself names would come after the request, and the scripted model goes by the last text.
  world.settings({ models: { categories: { quick: ["script/second"] } }, memory: { recall: false } });
  world.script([
    {
      model: "second",
      match: 'name="rebase-rule"',
      times: 1,
      toolCalls: [
        { name: "memory", arguments: { op: "read", name: "rebase-rule" } },
        { name: "nudge", arguments: { name: "rebase-rule", hint: "The note records that a rebase lost edits." } },
      ],
    },
    { model: "second", onTool: ".", text: "RESIDENT-TEXT-IS-DISCARDED" },
    { model: "second", text: "silent" },
    { model: "main", match: "rebase the worktree", times: 1, toolCalls: [{ name: "bash", arguments: { command: "sleep 8" } }] },
    { model: "main", onTool: "bash", text: "finished" },
  ]);
  const earlier = workers(process.pid);
  const client = await rpc(world);
  const main = workers(process.pid).find((pid) => !earlier.includes(pid));
  let residents;
  try {
    const settled = async (message) => {
      const from = client.events.length;
      await client.send("prompt", { message });
      await client.wait((event) => event.type === "agent_settled", from);
    };
    await settled("Please rebase the worktree");
    const log = world.modelLog().filter((row) => row.kind === "request");
    const resident = log.filter((row) => row.model === "second");
    check(resident.length >= 1, `the resident was asked: ${client.events.length} events`);
    equal([...resident[0].tools].sort(), ["memory", "nudge", "project_search", "read", "session_entries"], "exactly the five tools");
    const shown = JSON.stringify(client.events);
    check(shown.includes("recalled memory: The note records that a rebase lost edits."), "the note reached the main session");
    check(!shown.includes("RESIDENT-TEXT-IS-DISCARDED"), "text of the resident goes nowhere");
    const sent = world.modelLog().filter((row) => row.kind === "context_with_system").map((row) => JSON.stringify(row.event));
    check(sent.some((row) => row.includes("recalled memory:") && row.includes("sleep 8")), "delivered in the same turn, after the tool");

    residents = workers(main);
    equal(residents.length, 1, "one resident process");
    await settled("Look at the signing step certificates");
    for (let i = 0; i < 40 && world.modelLog().filter((row) => row.kind === "request" && row.model === "second").length <= resident.length; i++)
      await wait(250);
    check(
      world.modelLog().some((row) => row.kind === "request" && row.model === "second" && row.lastText.includes('name="signing-step"')),
      "a second note wakes it again",
    );
    equal(workers(main), residents, "it is still the same process");
    const traces = join(world.home, ".numaru", "kibitzer", "sessions");
    check(readFileSync(join(traces, readdirSync(traces)[0]), "utf8").includes('"nudged":["rebase-rule"]'), "the wake is on record");
  } finally {
    await client.close();
  }
  for (let i = 0; i < 20 && residents?.some(alive); i++) await wait(250);
  check(!residents?.some(alive), "no process is left behind");
}
