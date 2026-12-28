import { expect, test } from "bun:test";
import { decode, lineLimit } from "../../src/screen/wire.ts";
import { transport } from "../../src/screen/transport.ts";
test("v1 rejects response confusion, key collisions and byte overrun without replay", async () => {
  const good = JSON.stringify({
    v: 1,
    id: 1,
    sid: "s",
    ok: true,
    data: {
      released: true,
      route: "background",
      focusChanges: 0,
      restored: true,
      observed: "ok",
    },
  });
  expect(decode(good, "commit", "s", 1).ok).toBe(true);
  for (const bad of [
    good.replace("1", "2"),
    good.replace('"s"', '"z"'),
    good.replace('id":1', 'id":2'),
    good.replace("{", '{"v":1,'),
    good.replace('"route"', '"extra":1,"route"'),
    good + " ".repeat(lineLimit),
  ])
    expect(() => decode(bad, "commit", "s", 1)).toThrow("Protocol");
  const t = transport(
    {
      file: process.execPath,
      args: ["-e", "process.stdin.once('data',()=>console.log('{}'))"],
      cwd: process.cwd(),
      env: {},
    },
    () => {},
  );
  const reply = await t.request(
    "commit",
    {
      ticket: "t",
      permit: { call: "c", epoch: 1, deadlineMs: 1, approved: [] },
    },
    new AbortController().signal,
  );
  expect(reply.ok).toBe(false);
  if (!reply.ok) expect(reply.error.code).toBe("Protocol");
});
