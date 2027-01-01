// A message to a closed session without a terminal starts it again; one that had a terminal waits for its user.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/thread/cli.ts";
import { createClient, wakeSetting } from "../../src/thread/client.ts";
import { openStore } from "../../src/thread/db.ts";
import { hostStarter, type WakeOrder } from "../../src/thread/hosting.ts";
import { ok, saveSession, world } from "./support.ts";

let w: ReturnType<typeof world>;
let started: WakeOrder[];
const original = hostStarter.wake;
const launch = { command: "/bin/node", args: ["/opt/nmr/cli.js"], env: { MITDOL_PRODUCT_LAYER: "/opt/numaru" } };
beforeEach(() => {
  w = world();
  started = [];
  hostStarter.wake = (order) => void started.push(order);
});
afterEach(() => {
  hostStarter.wake = original;
  w.end();
});
async function closed(id: string, surface: "hosted" | "terminal", more: { socket?: string; pid?: number; cwd?: string } = {}): Promise<void> {
  const cwd = more.cwd ?? w.dir;
  const file = saveSession(w.dir, id, { cwd, name: id });
  await w.store.write((tx) =>
    tx.run(
      "INSERT INTO sessions (id, surface, cwd, file, name, launch, socket, secret, pid, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ...[id, surface, cwd, file, id, JSON.stringify(launch), more.socket ?? null, more.socket ? "s" : null, more.pid ?? null, w.store.now()],
    ),
  );
}
const client = (wakes = () => true) => createClient({ agentDir: w.dir, cwd: () => w.dir, uid: 1, user: "tester", store: w.store, wakes });

test("a closed session without a terminal is started again for a message, once until it has come up however many come", async () => {
  await closed("helper", "hosted");
  const outside = client();
  expect(ok(await outside.send({ thread: "helper", text: "wake up" }))).toMatchObject({ delivery: { kind: "queued_offline" }, woken: true });
  expect(started).toEqual([{ agentDir: w.dir, id: "helper", cwd: w.dir, launch }]);
  expect(ok(await outside.send({ thread: "helper", text: "and this" })).woken).toBeUndefined();
  w.tick(61_000);
  expect(ok(await outside.send({ thread: "helper", text: "still there?" })).woken).toBe(true);
  // It came up and closed again.
  w.tick(1000);
  await w.store.write((tx) => tx.run("UPDATE sessions SET opened_at = ? WHERE id = 'helper'", w.store.now()));
  w.tick(1000);
  expect(ok(await outside.send({ thread: "helper", text: "again" })).woken).toBe(true);
  expect(started).toHaveLength(3);
});

test("a session that had a terminal, one that still runs, and every session when the setting says no, are not started", async () => {
  await closed("desk", "terminal");
  await closed("busy", "hosted", { socket: "/nowhere", pid: process.pid });
  await closed("helper", "hosted");
  expect(ok(await client().send({ thread: "desk", text: "hello" })).woken).toBeUndefined();
  expect(ok(await client().send({ thread: "busy", text: "hello" })).woken).toBeUndefined();
  expect(ok(await client(() => false).send({ thread: "helper", text: "hello" })).woken).toBeUndefined();
  expect(started).toEqual([]);
});

test("a closed session whose folder is gone is not said to be started, and starts for the next message once the folder is back", async () => {
  const cwd = join(w.dir, "work");
  await closed("helper", "hosted", { cwd });
  const send = () => client().send({ thread: "helper", text: "hello", all_scope: true });
  const refused = ok(await send());
  expect(refused).toMatchObject({ delivery: { kind: "queued_offline" }, not_woken: { reason: "folder_missing", path: cwd } });
  expect(refused.woken).toBeUndefined();
  expect(started).toEqual([]);
  mkdirSync(cwd);
  expect(ok(await send())).toMatchObject({ delivery: { kind: "queued_offline", queue_position: 2 }, woken: true });
  expect(started).toHaveLength(1);
});

test("nmr thread send says that the folder is missing", async () => {
  const cwd = join(w.dir, "work");
  const root = join(w.dir, "root");
  mkdirSync(join(root, "agent"), { recursive: true });
  const store = openStore(join(root, "agent"));
  const file = saveSession(join(root, "agent"), "helper", { cwd });
  await store.write((tx) => tx.run("INSERT INTO sessions (id, surface, cwd, file, launch) VALUES ('helper', 'hosted', ?, ?, ?)", cwd, file, JSON.stringify(launch)));
  store.close();
  const printed = spyOn(console, "log").mockImplementation(() => {});
  try {
    await main(["send", "helper", "hello", "--all-scope"], root);
    expect(printed.mock.calls.flat().join("\n")).toContain(cwd);
  } finally {
    printed.mockRestore();
    process.exitCode = 0;
  }
});

test("a folder that goes away just before the start, and any other failed start, is told and does not block the next one", async () => {
  const cwd = join(w.dir, "work");
  mkdirSync(cwd);
  await closed("helper", "hosted", { cwd });
  const send = () => client().send({ thread: "helper", text: "hello", all_scope: true });
  hostStarter.wake = () => Promise.reject(new Error("no more processes"));
  expect(ok(await send())).toMatchObject({ not_woken: { reason: "start_failed", path: cwd, message: "no more processes" } });
  hostStarter.wake = (order) => {
    rmSync(cwd, { recursive: true });
    return original(order);
  };
  const late = ok(await send());
  expect(late).toMatchObject({ not_woken: { reason: "folder_missing", path: cwd } });
  expect(late.woken).toBeUndefined();
});

test("a stored launch that is no launch starts nothing, and names no other variables than those of the product", async () => {
  await closed("helper", "hosted");
  await w.store.write((tx) => tx.run("UPDATE sessions SET launch = ? WHERE id = 'helper'", JSON.stringify({ command: 7, args: [] })));
  expect(ok(await client().send({ thread: "helper", text: "hello" })).woken).toBeUndefined();
  await w.store.write((tx) => tx.run("UPDATE sessions SET launch = ? WHERE id = 'helper'", JSON.stringify({ ...launch, env: { ...launch.env, OPENAI_API_KEY: "sk-x" } })));
  w.tick(61_000);
  ok(await client().send({ thread: "helper", text: "hello" }));
  expect(started.map((order) => order.launch.env)).toEqual([launch.env]);
});

test("the setting is read from the settings file of the agent folder", () => {
  expect(wakeSetting(w.dir)).toBe(true);
  const folder = join(w.dir, "layer-data", "numaru");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ thread: { wake: false } }));
  expect(wakeSetting(w.dir)).toBe(false);
  writeFileSync(join(folder, "settings.json"), "{ broken");
  expect(wakeSetting(w.dir)).toBe(true);
});

test("the store keeps how to start a session without a terminal for a month after its last start", async () => {
  await closed("helper", "hosted");
  await closed("desk", "terminal");
  await w.store.write((tx) => tx.run("UPDATE sessions SET launch = NULL WHERE id = 'desk'"));
  saveSession(w.dir, "other", { cwd: w.dir });
  const kept = () => w.store.read((tx) => tx.all("SELECT id FROM sessions WHERE id IN ('helper', 'desk') ORDER BY id").map(({ id }) => id));
  w.tick(2 * 3600_000);
  ok(await client().send({ thread: "other", text: "sweep" }));
  expect(await kept()).toEqual(["helper"]);
  w.tick(31 * 24 * 3600_000);
  ok(await client().send({ thread: "other", text: "sweep again" }));
  expect(await kept()).toEqual([]);
});

test("a session started again from the shell of a helper does not start as a helper", async () => {
  const seen = join(w.dir, "env.json");
  const script = join(w.dir, "session.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env));\n`);
  const saved = { NUMARU_WORKER: process.env.NUMARU_WORKER, NUMARU_MEMORY_JOB: process.env.NUMARU_MEMORY_JOB };
  process.env.NUMARU_WORKER = "1";
  process.env.NUMARU_MEMORY_JOB = "tidy";
  try {
    void original({ agentDir: w.dir, id: "helper", cwd: w.dir, launch: { command: process.execPath, args: [script], env: {} } });
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (let i = 0; i < 200 && !existsSync(seen); i++) await Bun.sleep(25);
  const env = JSON.parse(readFileSync(seen, "utf8")) as Record<string, string>;
  expect([env.NUMARU_WORKER, env.NUMARU_MEMORY_JOB]).toEqual([undefined, undefined]);
});
