import type { FeatureModule } from "../../src/contract.ts";
import { background } from "../../src/background/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function tree(fake: Fake) {
  // The shell hands its child's pid over a named pipe: its write waits for this read, so nothing depends
  // on a folder-change notification, which is lost when the watch is not yet live under load.
  const pipe = join(fake.home, "child-pid");
  execFileSync("mkfifo", [pipe]);
  const ready = readFile(pipe, "utf8");
  let run: Awaited<ReturnType<typeof start>>;
  try {
    run = await start(
      fake,
      `sleep 1000 & child=$!; echo $child > '${pipe}'; trap 'kill "$child"; wait "$child"; exit' TERM; wait`,
    );
  } catch (error) {
    // No shell will open the pipe: release the pending read.
    writeFileSync(pipe, "");
    await ready;
    throw error;
  }
  return { ...run, child: Number((await ready).trim()) };
}

export function setup() {
  const guard: FeatureModule = {
    name: "guard",
    setup(_api, shared) {
      shared.provide("guard", {
        shellVerdict: () => ({ action: "allow", reason: "test allow" }),
      });
    },
  };
  return createFake(waiting, guard, background);
}
export async function start(fake: Fake, command: string) {
  const result = await fake.call("bg_run", { command });
  return result.details as { id: string; pid: number };
}
export async function done(fake: Fake, id: string) {
  return fake.api.jobs.get(id)!.result();
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
