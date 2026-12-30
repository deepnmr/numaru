import { start as spawn } from "../lib.mjs";
import { check, scriptLayer } from "../lib.mjs";

export default async function askHeadless(world) {
  world.script([
    {
      match: "ask question",
      toolCalls: [
        {
          name: "ask",
          arguments: {
            questions: [
              {
                question: "Which path?",
                options: [{ label: "First" }, { label: "Second" }],
              },
            ],
          },
        },
      ],
    },
  ]);
  await world.link();
  const events = [];
  const run = await new Promise((resolve, reject) => {
    const child = spawn(
      world.nmrPath,
      [
        "--layer",
        scriptLayer,
        "--trust-layer",
        "--print",
        "--mode",
        "json",
        "--model",
        "script/main",
        "ask question",
      ],
      { cwd: world.work, env: world.env(), stdio: ["ignore", "pipe", "pipe"] },
    );
    let pending = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
    child.stdout.on("data", (data) => {
      pending += data.toString();
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.startsWith("{"))
          events.push({ ...JSON.parse(line), receivedAt: performance.now() });
      }
    });
    child.stderr.on("data", (data) => {
      stderr += data.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolve({ code, stderr });
    });
  });
  check(run.code === 0, run.stderr);
  const start = events.find(
    (event) =>
      event.type === "tool_execution_start" && event.toolName === "ask",
  );
  const end = events.find(
    (event) => event.type === "tool_execution_end" && event.toolName === "ask",
  );
  check(
    start !== undefined && end !== undefined,
    "ask execution events missing",
  );
  check(JSON.stringify(end).includes("No answer"), "no-answer result missing");
  check(
    JSON.stringify(
      world
        .modelLog()
        .filter((entry) => entry.kind === "request")
        .at(-1),
    ).includes("safe default"),
    "safe default not visible to model",
  );
  // Engine events lack timestamps; compare monotonic receipt times on the JSON event stream.
  const startTime = start.receivedAt;
  const endTime = end.receivedAt;
  check(
    Number.isFinite(startTime) &&
      Number.isFinite(endTime) &&
      endTime - startTime < 1000,
    "ask did not complete within one second according to event timestamps",
  );
}
