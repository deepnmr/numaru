import { createServer } from "node:http";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { check, parseEvents, scriptLayer } from "../lib.mjs";

export default async (world) => {
  let version = "9999.1.1-1";
  const server = createServer((_req, res) =>
    res.end(JSON.stringify({ version })),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const registry = `http://127.0.0.1:${server.address().port}`;
  // RPC forwards UI notifications; assert the notice through its layer_event.
  try {
    world.settings({ admin: { registry } });
    const run = await world.nmr(
      ["--layer", scriptLayer, "--trust-layer", "--mode", "rpc"],
      { input: '{"id":"1","type":"prompt","message":"hello"}\n' },
    );
    const events = parseEvents(run.stdout);
    check(run.code === 0, run.stderr);
    check(
      events.some((e) => JSON.stringify(e).includes("9999.1.1-1")),
      `no update notice: ${run.stdout.slice(-1600)}`,
    );
    version = "0.0.1";
    rmSync(join(world.home, ".numaru", "update-check.json"), { force: true });
    const lower = await world.nmr(
      ["--layer", scriptLayer, "--trust-layer", "--mode", "rpc"],
      { input: '{"id":"2","type":"prompt","message":"hello"}\n' },
    );
    check(lower.code === 0, lower.stderr);
    check(
      !parseEvents(lower.stdout).some((e) =>
        JSON.stringify(e).includes("update_notice"),
      ),
      "lower version was announced",
    );
    writeFileSync(
      join(world.agentDir(), "engine.json"),
      JSON.stringify({
        permissions: {
          default: "allow",
          rules: [{ tool: "image_generate", action: "deny" }],
        },
      }),
    );
    world.script([
      {
        match: "denied image",
        toolCalls: [
          { name: "image_generate", arguments: { prompt: "a circle" } },
        ],
      },
    ]);
    const denied = await world.ask("denied image");
    check(
      /denied|deny|permission/i.test(denied.answer) &&
        !denied.answer.includes("Image request failed:"),
      `image deny rule: ${denied.answer}`,
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};
