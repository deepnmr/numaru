import { check } from "../lib.mjs";
import { project } from "./lsp-real-server.mjs";
import backgroundCleanup from "./bg-no-leftover.mjs";

// Extension point: the background unit can pass its recorded process ids here too.
const exists = (target) => {
  try {
    process.kill(target, 0);
    return true;
  } catch {
    return false;
  }
};

// Linux reaps the killed children of the group a few milliseconds after the engine has exited.
const groupGone = async (pid) => {
  for (const end = Date.now() + 2000; Date.now() < end; ) {
    if (!exists(-pid)) return true;
    await new Promise((done) => setTimeout(done, 20));
  }
  return !exists(-pid);
};

export async function assertProcessesGone(pids) {
  check(pids.length > 0, "at least one process was recorded");
  for (const pid of pids) {
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {
      /* ESRCH means gone. */
    }
    check(!alive, `process ${pid} is still alive`);
    // The language server and all tsserver descendants share the recorded process group.
    check(await groupGone(pid), `process group ${pid} still exists after 2 seconds`);
  }
}

export default async function noLeftovers(world) {
  project(world);
  world.script([
    {
      match: "diagnose",
      toolCalls: [{ name: "code_diagnostics", arguments: { path: "." } }],
    },
  ]);
  const run = await world.ask("diagnose project");
  check(run.code === 0, `engine exit ${run.code}: ${run.stderr.slice(-500)}`);
  const records = run.events.filter(
    (event) =>
      event.type === "layer_event" &&
      (event.name === "codetools_process" ||
        event.event === "codetools_process"),
  );
  const pids = records
    .map((event) => event.data?.pid)
    .filter((pid) => typeof pid === "number");
  await assertProcessesGone(pids);
  await backgroundCleanup(world);
}
