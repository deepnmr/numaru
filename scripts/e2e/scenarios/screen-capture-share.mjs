import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkImage } from "../../../test/screen/image-probe.mjs";
import {
  setup,
  rpc,
  results,
  assert,
  capture,
  permissions,
  end,
} from "../../../test/screen/engine.mjs";

export default async (w) => {
  await checkImage();
  await setup(w);
  for (const mode of ["no", "yes", "deny"]) {
    w.extraEnv.SCREEN_DIALOG = mode === "no" ? "no" : "yes";
    permissions(w, [
      { tool: "bash", match: "*", action: "allow" },
      ...(mode === "deny"
        ? [
            {
              tool: "read",
              match: join(w.home, ".numaru/screen/captures/*"),
              action: "deny",
            },
          ]
        : []),
    ]);
    w.script([
      {
        match: "^capture$",
        toolCalls: [{ name: "screen", arguments: capture }],
      },
      {
        match: "^read (.+)$",
        toolCalls: [{ name: "read", arguments: { path: "$1" } }],
      },
    ]);
    const r = await rpc(w);
    let path;
    try {
      await r.turn("capture");
      const msg = results(w).at(-1);
      assert.ok(!msg.isError, msg.text);
      path = JSON.parse(msg.text).path;
      if (mode === "no") {
        assert.equal(path, undefined);
        continue;
      }
      assert.equal(statSync(path).mode & 511, 384);
      await r.turn("read " + path);
      const read = end(r.events, "read").at(-1);
      if (mode === "deny")
        assert.ok(
          read?.isError && /deny|denied/i.test(JSON.stringify(read)),
          JSON.stringify(read),
        );
      else
        assert.ok(
          read?.result?.content.some(
            (p) => p.type === "image" && p.mimeType === "image/png",
          ),
          JSON.stringify(read),
        );
    } finally {
      await r.close();
    }
    assert.ok(!existsSync(path), "session cleanup");
  }
};
