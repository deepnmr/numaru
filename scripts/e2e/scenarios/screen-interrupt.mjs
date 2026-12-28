import { join } from "node:path";
import { signalPipe } from "../lib.mjs";
import {
  setup,
  assert,
  script,
  rpc,
  status,
  end,
} from "../../../test/screen/engine.mjs";

export default async (w) => {
  const treePipe = join(w.root, "first-tree");
  const readTree = signalPipe(treePipe);
  const calls = await setup(w, { treePipe });
  for (const command of ["abort", "screen-stop"]) {
    script(w, [
      {
        action: "wait",
        args: {
          win: "w",
          role: "button",
          name: "Never",
          state: "present",
          timeoutMs: 10000,
        },
      },
      status,
    ]);
    const r = await rpc(w);
    try {
      const before = calls().length;
      const started = readTree(5000);
      await r.send("prompt", { message: "step 0" });
      const result = await started;
      if (result.code !== 0 || result.stdout.trim() !== "tree" ||
          !calls().slice(before).includes("tree")) throw Error("Wait not started");
      const start = performance.now();
      const settled = r.wait((e) => e.type === "agent_settled");
      const done = r.wait(
        (e) => e.type === "tool_execution_end" && e.toolName === "screen",
      );
      const reply =
        command === "abort"
          ? r.send("abort")
          : r.send("prompt", { message: "/screen-stop" });
      await Promise.all([done, reply]);
      assert.ok(performance.now() - start < 1000, "stop too slow");
      await settled;
      await r.turn("step 1");
      assert.ok(
        JSON.stringify(end(r.events).at(-1)).includes("Stopped"),
        JSON.stringify(end(r.events).at(-1)),
      );
      assert.ok(calls().slice(before).includes("stop"));
    } finally {
      await r.close();
    }
  }
};
