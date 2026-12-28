// `--yolo` on the real engine: a shell command an ask rule stops runs without a question and without a screen, in the
// session, in a background command, in a sub-agent and in a graph helper. A deny rule still stops it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export default async function scenario(world) {
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  const rules = [
    { tool: "bash", match: "rm *", action: "ask" },
    { tool: "bash", match: "mv *", action: "deny" },
  ];
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { rules } }), { mode: 0o600 });
  const file = (name) => join(world.work, name);
  const put = (...names) => names.forEach((name) => writeFileSync(file(name), "x"));
  const call = (match, name, args) => ({ match, times: 1, toolCalls: [{ name, arguments: args }] });
  const rm = (name) => ({ command: `rm -f '${file(name)}'` });
  const node = (id, prompt) => ({ id, prompt, category: "quick" });
  const script = () =>
    world.script([
      call("^main turn", "bash", rm("main")),
      call("^denied turn", "bash", { command: `mv '${file("denied")}' '${file("moved")}'` }),
      call("^background turn", "bg_run", rm("background")),
      call("^child turn", "task", { tasks: [{ prompt: "CHILD-WORK" }] }),
      call("CHILD-WORK", "bash", rm("child")),
      call("^graph turn", "workflow", {
        action: "start",
        definition: { key: "yolo", name: "yolo", nodes: [node("one", "HELPER-WORK")] },
      }),
      call("HELPER-WORK", "bash", rm("helper")),
      { onTool: ".", text: "finished" },
      { text: "finished" },
    ]);
  const gone = async (name) => {
    for (let i = 0; i < 80 && existsSync(file(name)); i++) await new Promise((done) => setTimeout(done, 250));
    return !existsSync(file(name));
  };

  put("main");
  script();
  await world.ask("main turn");
  check(existsSync(file("main")), "without --yolo the command is refused");

  put("main", "denied");
  script();
  await world.ask("main turn", { args: ["--yolo", "--"] });
  check(!existsSync(file("main")), "with --yolo it runs without a screen");
  await world.ask("denied turn", { args: ["--yolo", "--"] });
  check(existsSync(file("denied")), "a deny rule still holds");

  put("main", "background", "child", "helper");
  script();
  const client = await rpc(world, ["--yolo"]);
  try {
    for (const name of ["main", "background", "child", "graph"]) {
      const from = client.events.length;
      await client.send("prompt", { message: `${name} turn` });
      await client.wait((event) => event.type === "agent_settled", from);
      const target = name === "graph" ? "helper" : name;
      check(await gone(target), `${target}: the command ran`);
    }
    const asked = client.events.filter((event) => event.type === "extension_ui_request" && event.method === "confirm");
    check(asked.length === 0, `no question was shown: ${JSON.stringify(asked).slice(0, 300)}`);
  } finally {
    await client.close();
  }
}
