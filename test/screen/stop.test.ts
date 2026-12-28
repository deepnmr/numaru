import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
import { transport } from "../../src/screen/transport.ts";
test("late yes, abort and release uncertainty", async () => {
  const a = rig();
  await a.tree();
  a.b.name = "Pay";
  a.b.release = false;
  const c = new AbortController();
  a.context.signal = c.signal;
  a.context.ui.confirm = async () => {
    c.abort();
    return true;
  };
  const start = performance.now();
  expect(await a.press()).toContain("ReleaseUnknown");
  expect(performance.now() - start).toBeLessThan(1000);
  expect(a.b.commits).toBe(0);
  expect(await a.tree()).toContain("Stopped");
});
test("pulse loss and EOF stop the channel in one second", async () => {
  for (const mode of ["pulse", "EOF"]) {
    const code =
      "process.stdin.once('data',b=>{const {id,sid}=JSON.parse(String(b));console.log(JSON.stringify({id,sid,v:1,ok:true,data:{platform:'test',helperBuild:'1',features:[],limits:{nodes:500,lineBytes:1,textChars:1}}}));" +
      (mode === "EOF" ? "process.stdin.destroy()" : "process.stdin.resume()") +
      "})";
    const fault = Promise.withResolvers<boolean>();
    const t = transport(
      {
        file: process.execPath,
        args: ["-e", code],
        env: {},
        cwd: process.cwd(),
      },
      fault.resolve,
    );
    const start = performance.now();
    expect(
      (
        await t.request(
          "hello",
          { platform: "test", clientBuild: "1" },
          new AbortController().signal,
        )
      ).ok,
    ).toBe(true);
    expect(await fault.promise).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  }
});
