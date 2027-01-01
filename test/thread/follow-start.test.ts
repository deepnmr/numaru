import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { listen, Stream, type Info } from "../../src/thread/endpoint.ts";
import { follow, type Shown } from "../../src/thread/follow.ts";

const info = { thread_id: "session", phase: "mid_turn", turn_id: "42" } as Info;
const holder = async () => undefined;

test("an already cancelled follow skips discovery", async () => {
  const find = async () => { throw new Error("unexpected discovery"); };
  expect(await follow({ find, holder }, { thread: "alias" }, () => {}, AbortSignal.abort())).toMatchObject({ end: "cancelled" });
});

test("a wait longer than a timer can hold does not end at once", async () => {
  const stop = new AbortController();
  const find = () => new Promise<never>(() => {});
  const result = follow({ find, holder }, { thread: "alias", wait_ms: 2 ** 31 }, () => {}, stop.signal);
  await Bun.sleep(50);
  stop.abort();
  expect(await result).toMatchObject({ end: "cancelled" });
});

for (const end of ["timeout", "cancelled"] as const) {
  test(`${end} interrupts stalled discovery`, async () => {
    const stop = new AbortController();
    const started = Promise.withResolvers<void>();
    const find = () => {
      started.resolve();
      return new Promise<never>(() => {});
    };
    const result = follow({ find, holder }, { thread: "alias", until_closed: true, wait_ms: end === "timeout" ? 10 : undefined }, () => {}, stop.signal);
    await started.promise;
    if (end === "cancelled") stop.abort();
    expect(await result).toEqual({ kind: "ok", thread_id: "alias", end, dropped: 0, reconnects: 0 });
  });

  test(`${end} closes the socket without waiting for a first answer`, async () => {
    const dir = mkdtempSync("/tmp/follow-");
    const address = { socket: join(dir, "silent.sock"), secret: "secret" };
    const asked = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const server = createServer((peer) => {
      peer.once("data", () => asked.resolve());
      peer.once("close", () => closed.resolve());
    });
    const stop = new AbortController();
    try {
      await new Promise<void>((resolve) => server.listen(address.socket, resolve));
      const find = async () => ({ thread_id: info.thread_id, address, info });
      const events: Shown[] = [];
      const result = follow({ find, holder }, { thread: "alias", wait_ms: end === "timeout" ? 250 : undefined }, (event) => events.push(event), stop.signal);
      await asked.promise;
      if (end === "cancelled") stop.abort();
      expect(await result).toMatchObject({ kind: "ok", thread_id: "session", end, reconnects: 0 });
      await closed.promise;
      expect(events).toEqual([]);
    } finally {
      stop.abort();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const until_closed of [false, true]) {
  test(`the discovered turn ended before the idle subscription (until_closed=${until_closed})`, async () => {
    const dir = mkdtempSync("/tmp/follow-");
    async function* events() {
      yield { event: "turn_start", turn_id: "43" };
      yield { event: "turn_end", turn_id: "43", outcome: "completed" };
      yield { event: "closed", reason: "quit" };
    }
    const address = await listen(dir, async () => new Stream({ ...info, phase: "idle" }, events(), () => {}));
    try {
      const find = async () => ({ thread_id: info.thread_id, address, info });
      const seen: string[] = [];
      const result = await follow({ find, holder, quietMs: 0 }, { thread: "alias", until_closed }, ({ event }) => seen.push(event));
      expect(result).toMatchObject(until_closed ? { end: "closed" } : { end: "turn_ended", turn_id: "42", outcome: "unknown" });
      expect(seen).toEqual(until_closed ? ["state", "turn_start", "turn_end", "closed"] : ["state"]);
    } finally {
      address.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
