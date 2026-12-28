import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("file save, send, pay and delete each require a real yes just before commit", async () => {
  for (const label of ["Save file", "파일 저장", "Send", "Pay", "Delete"])
    for (const choice of ["yes", "no", "headless"]) {
      const a = rig();
      a.b.name = label;
      await a.tree();
      a.fake.hasUI = choice !== "headless";
      let asks = 0;
      a.context.ui.confirm = async (_, msg) => {
        expect(msg).toContain(label);
        expect(a.b.commits).toBe(0);
        asks++;
        return choice === "yes";
      };
      await a.press();
      expect(asks).toBe(choice === "headless" ? 0 : 1);
      expect(a.b.commits).toBe(choice === "yes" ? 1 : 0);
    }
});
