import { createServer } from "node:http";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { check, parseEvents, scriptLayer } from "../lib.mjs";

export default async (world) => {
  let version = "9999.1.1-1";
  let asked = 0;
  let delayMs = 0;
  const server = createServer((_req, res) => {
    asked++;
    setTimeout(() => res.end(JSON.stringify({ version })), delayMs);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const registry = `http://127.0.0.1:${server.address().port}`;
  // RPC forwards UI notifications; assert the notice through its layer_event.
  try {
    world.settings({ admin: { registry } });
    const rpc = (id, holdMs) =>
      world.nmr(["--layer", scriptLayer, "--trust-layer", "--mode", "rpc"], {
        input: `{"id":"${id}","type":"prompt","message":"hello"}\n`,
        holdMs,
      });
    const told = (run) => parseEvents(run.stdout).some((e) => JSON.stringify(e).includes("9999.1.1-1"));
    const run = await rpc("1", 3000);
    check(run.code === 0, run.stderr);
    check(told(run), `no update notice: ${run.stdout.slice(-1600)}`);
    // Runs that end at once, mostly before a slow registry answers: the one that asked or the next one tells it, once.
    rmSync(join(world.home, ".numaru", "update-check.json"), { force: true });
    asked = 0;
    delayMs = 1500;
    const short = await rpc("s", 0);
    const after = await rpc("t", 0);
    delayMs = 0;
    check(short.code === 0 && after.code === 0, short.stderr + after.stderr);
    check(told(short) !== told(after), `the notice of short runs: ${told(short)}, ${told(after)}`);
    check(asked === 1, `the registry was asked ${asked} times by two short runs`);
    version = "0.0.1";
    rmSync(join(world.home, ".numaru", "update-check.json"), { force: true });
    const lower = await world.nmr(
      ["--layer", scriptLayer, "--trust-layer", "--mode", "rpc"],
      { input: '{"id":"2","type":"prompt","message":"hello"}\n', holdMs: 3000 },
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
