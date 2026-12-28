import { expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  identity,
  stopOrphan,
  saveProcess,
  type ProcessRecord,
} from "../../src/background/process.ts";
import { setup, alive, start, done } from "./support.ts";
import type { Fake } from "../support/fake-api.ts";

function bounded<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("process event timed out")),
      3000,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function survivor(fake: Fake) {
  const child: ChildProcess = spawn(
    process.execPath,
    [
      "-e",
      `
    const {spawn} = require('node:child_process');
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => process.exit()); process.send('ready'); setInterval(() => {}, 10000)"], {stdio: ['ignore', 'ignore', 'ignore', 'ipc']});
    child.on('message', () => process.send(child.pid));
    child.on('exit', () => process.exit());
    process.on('SIGTERM', () => {});
  `,
    ],
    { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  const exited = once(child, "exit");
  const [descendant] = await bounded(once(child, "message"));
  const pid = child.pid!;
  const info = await identity(pid);
  expect(info).toBeDefined();
  const record: ProcessRecord = {
    id: "old-job",
    pid,
    ...info!,
    command: "test process tree",
    title: "surviving tree",
  };
  saveProcess(fake.shared.configRoot(), record);
  fake.context().session.entries.append("numaru:bg-process", record);
  const stored = fake.entries.find(
    (entry) => entry.type === "numaru:bg-process",
  )!.data as ProcessRecord;
  return {
    record: stored,
    async assertExited() {
      await bounded(exited);
      expect(alive(pid)).toBe(false);
      expect(alive(Number(descendant))).toBe(false);
    },
    async cleanup() {
      if (alive(pid) || alive(Number(descendant)))
        process.kill(-pid, "SIGTERM");
      await bounded(exited);
      expect(alive(pid)).toBe(false);
      expect(alive(Number(descendant))).toBe(false);
    },
  };
}

test("resume reports survivor and old bg_kill id ends its whole group", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    await fake.fire("session_start", { reason: "resume" });
    const prompt = await fake.systemPrompt();
    expect(prompt).toContain(`Process ${tree.record.pid}`);
    expect(prompt).toContain(
      '"surviving tree" from before the restart is still running',
    );
    expect(prompt).toContain("bg_kill with id old-job");
    expect(alive(tree.record.pid)).toBe(true);
    await fake.call("bg_kill", { id: "old-job" });
    await tree.assertExited();
    expect(fake.entries.some((e) => e.type === "numaru:bg-process-ended")).toBe(
      true,
    );
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

test("mismatched start time is gone and never signalled", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    tree.record.startTime = "not this process";
    saveProcess(fake.shared.configRoot(), tree.record);
    fake.setSettings("background", { orphans: "kill" });
    await fake.fire("session_start", { reason: "resume" });
    expect(await fake.systemPrompt()).toContain("is gone");
    await fake.call("bg_kill", { id: "old-job" });
    expect(alive(tree.record.pid)).toBe(true);
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

test("bg_kill rechecks identity after discovery", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    await fake.fire("session_start", { reason: "resume" });
    tree.record.startTime = "reused pid";
    await fake.call("bg_kill", { id: "old-job" });
    expect(alive(tree.record.pid)).toBe(true);
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

test("unsafe pid and layer process group are never signalled", async () => {
  const own = await identity(process.pid);
  expect(own).toBeDefined();
  const record: ProcessRecord = {
    id: "unsafe",
    pid: process.pid,
    ...own!,
    command: "self",
    title: "self",
  };
  expect(await stopOrphan(record)).toBe(false);
  expect(await stopOrphan({ ...record, pid: 1 })).toBe(false);
  expect(await stopOrphan({ ...record, pgid: 1 })).toBe(false);
});

test("kill policy stops survivors at startup", async () => {
  const fake = setup();
  fake.hasUI = true;
  fake.answers.select = () => "Stop it";
  const tree = await survivor(fake);
  try {
    fake.setSettings("background", { orphans: "kill" });
    await fake.fire("session_start", { reason: "startup" });
    await tree.assertExited();
    expect(await fake.systemPrompt()).toContain(
      "from before the restart is still running",
    );
    expect(await fake.systemPrompt()).toContain("is gone");
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

for (const policy of ["ask", "keep"]) {
  test(`${policy} headless leaves survivors running`, async () => {
    const fake = setup();
    const tree = await survivor(fake);
    try {
      fake.setSettings("background", { orphans: policy });
      await fake.fire("session_start", { reason: "resume" });
      expect(alive(tree.record.pid)).toBe(true);
      expect(await fake.systemPrompt()).toContain("still running");
    } finally {
      await tree.cleanup();
      fake.dispose();
    }
  });
}

for (const answer of ["Stop it", "Leave it running"]) {
  test(`ask with UI asks once: ${answer}`, async () => {
    const fake = setup();
    const tree = await survivor(fake);
    try {
      fake.hasUI = true;
      let asks = 0;
      fake.answers.select = (_title, options) => {
        asks++;
        expect(options).toEqual(["Stop it", "Leave it running"]);
        return answer;
      };
      await fake.fire("session_start", { reason: "resume" });
      await fake.fire("session_start", { reason: "resume" });
      expect(asks).toBe(1);
      if (answer === "Stop it") await tree.assertExited();
      else expect(alive(tree.record.pid)).toBe(true);
    } finally {
      await tree.cleanup();
      fake.dispose();
    }
  });
}

test("bg_run persists OS identity and normal completion records ended", async () => {
  const fake = setup();
  fake.hasUI = true;
  fake.answers.confirm = true;
  try {
    const run = await start(fake, "read line");
    const record = fake.entries.find((e) => e.type === "numaru:bg-process")
      ?.data as ProcessRecord;
    expect(record.id).toBe(run.id);
    expect(record.pid).toBe(run.pid);
    expect(record.pgid).toBe(run.pid);
    expect(record.startTime).toBe((await identity(run.pid))!.startTime);
    await fake.call("bg_input", { id: run.id, text: "done\n" });
    await done(fake, run.id);
    expect(fake.entries.some((e) => e.type === "numaru:bg-process-ended")).toBe(
      true,
    );
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
