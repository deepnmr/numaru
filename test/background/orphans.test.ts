import { expect, spyOn, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { birthOf } from "../../src/core/process.ts";
import {
  startTime,
  stopOrphan,
  saveProcess,
  type ProcessRecord,
} from "../../src/background/process.ts";
import { setup, alive, start, done } from "./support.ts";
import { type Fake, text } from "../support/fake-api.ts";

function bounded<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("process event timed out")),
      10_000,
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
  const birth = birthOf(pid);
  expect(birth).toBeDefined();
  const record: ProcessRecord = {
    id: "old-job",
    pid,
    pgid: pid,
    birth,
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

/** The record as older versions wrote it, with the start as `ps` shows it, moved by some seconds. */
async function olderRecord(fake: Fake, record: ProcessRecord, moved: number) {
  const started = Date.parse(`${await startTime(record.pid)} UTC`);
  delete record.birth;
  // "Wed, 30 Dec 2026 12:00:00 GMT" becomes "Wed Dec 30 12:00:00 2026".
  const [day, date, month, year, time] = new Date(started + moved * 1000).toUTCString().split(/,? /);
  record.startTime = `${day} ${month} ${date} ${time} ${year}`;
  saveProcess(fake.shared.configRoot(), record);
}

test("a survivor of an older version is recognised although ps moved its start by a second", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    await olderRecord(fake, tree.record, 1);
    await fake.fire("session_start", { reason: "resume" });
    expect(await fake.systemPrompt()).toContain("still running");
    await fake.call("bg_kill", { id: "old-job" });
    await tree.assertExited();
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

test("a process of another start is gone and never signalled", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    await olderRecord(fake, tree.record, 100);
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

const unproven: [string, (fake: Fake, record: ProcessRecord) => Promise<void>][] = [
  ["whose start could not be read when it began", async (fake, record) => {
    delete record.birth;
    saveProcess(fake.shared.configRoot(), record);
  }],
  ["whose start was read in another way", async (fake, record) => {
    record.birth = "other:1";
    saveProcess(fake.shared.configRoot(), record);
  }],
  // Seoul, and Kathmandu with its quarter of an hour.
  ["of an older version, written in another time zone", (fake, record) => olderRecord(fake, record, 9 * 3600)],
  ["of an older version, written in a zone off the full hour", (fake, record) => olderRecord(fake, record, 5.75 * 3600)],
];
for (const [which, change] of unproven) {
  test(`a survivor ${which} is neither signalled nor taken for ended`, async () => {
    const fake = setup();
    const tree = await survivor(fake);
    try {
      await change(fake, tree.record);
      fake.setSettings("background", { orphans: "kill" });
      await fake.fire("session_start", { reason: "resume" });
      const answer = await fake.call("bg_kill", { id: "old-job" });
      expect(answer.isError).toBe(true);
      expect(text(answer)).toContain(String(tree.record.pid));
      expect(await fake.systemPrompt()).toContain(`${tree.record.pid}`);
      expect(alive(tree.record.pid)).toBe(true);
      expect(fake.entries.some((e) => e.type === "numaru:bg-process-ended")).toBe(false);
    } finally {
      await tree.cleanup();
      fake.dispose();
    }
  });
}

/** Runs it while SIGKILL reaches nobody, as with a process that hangs in the system. */
async function withoutKill<T>(run: () => Promise<T>): Promise<T> {
  const kill = process.kill.bind(process);
  const spy = spyOn(process, "kill").mockImplementation((pid, signal) =>
    signal === "SIGKILL" ? true : kill(pid, signal),
  );
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
}
const ended = (fake: Fake) =>
  fake.entries.filter((e) => e.type === "numaru:bg-process-ended").length;

test("a survivor that SIGKILL does not end is reported with its pid and can be stopped later", async () => {
  const fake = setup();
  // Unlike the tree above it does not end by itself after SIGTERM.
  const child = spawn("sh", ["-c", "trap '' TERM; echo ready; while :; do sleep 1; done"], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = once(child, "exit");
  const pid = child.pid!;
  try {
    await bounded(once(child.stdout!, "data"));
    const record: ProcessRecord = { id: "old-job", pid, pgid: pid, birth: birthOf(pid), command: "stubborn", title: "stubborn" };
    saveProcess(fake.shared.configRoot(), record);
    fake.context().session.entries.append("numaru:bg-process", record);
    await fake.fire("session_start", { reason: "resume" });
    const refused = await withoutKill(() => fake.call("bg_kill", { id: "old-job" }));
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(String(pid));
    expect(ended(fake)).toBe(0);
    expect((await fake.call("bg_kill", { id: "old-job" })).isError).toBeUndefined();
    await bounded(exited);
    expect(ended(fake)).toBe(1);
  } finally {
    try {
      if (alive(pid)) process.kill(-pid, "SIGKILL");
    } catch {
      // macOS refuses a signal to a group of ended, uncollected processes: nothing is left to stop.
    }
    fake.dispose();
  }
}, 20_000);

test("a command that SIGKILL does not end is reported with its pid and can be stopped later", async () => {
  const fake = setup();
  const run = await start(fake, "trap '' TERM; echo ready; while :; do sleep 1; done");
  try {
    while (!text(await fake.call("bg_output", { id: run.id })).includes("ready")) await Bun.sleep(5);
    const refused = await withoutKill(() => fake.call("bg_kill", { id: run.id }));
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(String(run.pid));
    expect(ended(fake)).toBe(0);
    expect((await fake.call("bg_kill", { id: run.id })).isError).toBeUndefined();
    expect(alive(run.pid)).toBe(false);
    expect(ended(fake)).toBe(1);
  } finally {
    try {
      if (alive(run.pid)) process.kill(-run.pid, "SIGKILL");
    } catch {
      // macOS refuses a signal to a group of ended, uncollected processes: nothing is left to stop.
    }
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
}, 20_000);

test("bg_kill rechecks identity after discovery", async () => {
  const fake = setup();
  const tree = await survivor(fake);
  try {
    await fake.fire("session_start", { reason: "resume" });
    tree.record.birth = tree.record.birth!.replace(/\d+$/, "1");
    await fake.call("bg_kill", { id: "old-job" });
    expect(alive(tree.record.pid)).toBe(true);
  } finally {
    await tree.cleanup();
    fake.dispose();
  }
});

test("unsafe pid and layer process group are never signalled", async () => {
  const record: ProcessRecord = {
    id: "unsafe",
    pid: process.pid,
    pgid: process.pid,
    birth: birthOf(process.pid),
    command: "self",
    title: "self",
  };
  expect(await stopOrphan(record)).toBe("unreadable");
  expect(await stopOrphan({ ...record, pid: 1 })).toBe("unreadable");
  expect(await stopOrphan({ ...record, pgid: 1 })).toBe("unreadable");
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
    expect(record.birth).toBe(birthOf(run.pid));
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
