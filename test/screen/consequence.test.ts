import { expect, test } from "bun:test";
import { point, rig } from "./fake.ts";
test("target labels apply to button, menu, default key and coordinate", async () => {
  for (const label of [
    "구매",
    "판매",
    "전송",
    "삭제",
    "buy",
    "sell",
    "send",
    "delete",
  ])
    for (const [action, params] of [
      ["press", {}],
      ["menu", { path: ["Action"] }],
      ["click", { point }],
      ["chord", { keys: ["enter"] }],
    ] as const) {
      const a = rig();
      a.b.name = label;
      await a.tree();
      if (action === "click") await a.capture();
      a.context.ui.confirm = async (title) => {
        expect(a.b.commits).toBe(0);
        return title.includes("forward");
      };
      expect(
        await a.call(action, {
          win: "w",
          ref: "r",
          gen: "g1",
          route: "foreground",
          params,
        }),
      ).toContain("ConsentRequired");
      expect(a.b.commits).toBe(0);
    }
});
