import { check } from "../lib.mjs";
import { start as spawn } from "../lib.mjs";
import { scriptLayer } from "../lib.mjs";

export default async function (world) {
  world.script([
    {
      match: "^parent$",
      toolCalls: [
        {
          name: "task",
          arguments: {
            tasks: [{ prompt: "background child", name: "background" }],
            background: true,
          },
        },
      ],
    },
    { onTool: "^task$", text: "background accepted $RESULT" },
  ]);
  await world.link();
  const child = spawn(
    world.nmrPath,
    [
      "--layer",
      scriptLayer,
      "--trust-layer",
      "--mode",
      "rpc",
      "--model",
      "script/main",
    ],
    { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "pipe"] },
  );
  const events = [];
  let buffered = "",
    stderr = "";
  const completed = Promise.withResolvers();
  const timer = setTimeout(
    () =>
      completed.reject(
        new Error(
          `No background delivery: ${stderr} ${JSON.stringify(events.filter((event) => event.type === "message_end").map((event) => event.message))}`,
        ),
      ),
    10000,
  );
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    let end;
    while ((end = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      if (!line.startsWith("{")) continue;
      const event = JSON.parse(line);
      events.push(event);
      if (
        event.type === "message_end" &&
        event.message?.role === "custom" &&
        JSON.stringify(event.message).includes("background child")
      )
        completed.resolve();
    }
  });
  child.once("error", completed.reject);
  child.stdin.write(
    `${JSON.stringify({ type: "prompt", message: "parent" })}\n`,
  );
  try {
    await completed.promise;
    const deliveries = events.filter(
      (event) =>
        event.type === "message_end" &&
        event.message?.role === "custom" &&
        JSON.stringify(event.message).includes("background child"),
    );
    check(deliveries.length === 1, JSON.stringify(deliveries));
    const result = events.find(
      (event) =>
        event.type === "message_end" && event.message?.toolName === "task",
    );
    check(result?.message.durationMs < 500, JSON.stringify(result));
  } finally {
    clearTimeout(timer);
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("close", resolve));
  }
}
