import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { herdr } from "../../src/herdr/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const keys = ["HERDR_ENV", "HERDR_SOCKET_PATH", "HERDR_PANE_ID"] as const;
const saved = keys.map((key) => process.env[key]);
let fake: Fake | undefined;
let server: Server | undefined;
let folder: string | undefined;
afterEach(() => {
  fake?.dispose();
  server?.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
  fake = undefined;
  server = undefined;
  folder = undefined;
  keys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  });
});

async function pane(mode: Fake["mode"], listen = true) {
  folder = mkdtempSync(join(tmpdir(), "nmr-herdr-"));
  const path = join(folder, "s");
  const seen: string[] = [];
  const seqs: number[] = [];
  if (listen) {
    const listening = createServer((socket) => {
      socket.on("data", (data) => {
        const { method, params } = JSON.parse(data.toString());
        seen.push(`${params.pane_id} ${params.agent} ${params.state ?? method}`);
        seqs.push(params.seq);
        socket.end("{}\n");
      });
    });
    server = listening;
    await new Promise<void>((done) => listening.listen(path, done));
  }
  Object.assign(process.env, { HERDR_ENV: "1", HERDR_SOCKET_PATH: path, HERDR_PANE_ID: "w1:p1" });
  const created = createFake(herdr);
  created.mode = mode;
  fake = created;
  return { fake: created, seen, seqs };
}

test("a terminal session reports idle, working and blocked, and leaves the list on quit", async () => {
  const { fake, seen, seqs } = await pane("tui");
  await fake.fire("session_start", { reason: "startup" });
  await fake.fire("agent_start", {});
  await fake.fire("ui_prompt_start", {});
  await fake.fire("ui_prompt_start", {});
  await fake.fire("ui_prompt_end", {});
  await fake.fire("ui_prompt_end", {});
  await fake.fire("agent_settled", { aborted: false });
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(seen).toEqual(
    ["idle", "working", "blocked", "working", "idle", "pane.release_agent"].map((state) => `w1:p1 numaru ${state}`),
  );
  expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
});

test("sessions without a terminal screen report nothing", async () => {
  const { fake, seen } = await pane("json");
  await fake.fire("session_start", { reason: "startup" });
  await fake.fire("agent_start", {});
  await fake.fire("session_shutdown", { reason: "quit" });
  await Bun.sleep(30);
  expect(seen).toEqual([]);
});

test("an unreachable herdr does not fail the session", async () => {
  const { fake } = await pane("tui", false);
  await fake.fire("session_start", { reason: "startup" });
  await fake.fire("session_shutdown", { reason: "quit" });
});
