import { statSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { configure, steps, op, results, parsed } from "../browser-support.mjs";
export default async (world) => {
  configure(world);
  const run = await steps(world, [
    op("open", { url: "data:text/html,<title>Profile</title>" }),
    op("status"),
    op("close"),
  ]);
  const state = results(run)
    .map(parsed)
    .find((value) => value.pid);
  check(state, `no process status: ${run.stdout.slice(-1000)}`);
  equal(
    state.profile,
    join(world.home, ".numaru/browser/profile"),
    "dedicated profile",
  );
  equal(statSync(state.profile).mode & 0o777, 0o700, "private profile");
  let alive = true;
  try {
    process.kill(state.pid, 0);
  } catch {
    alive = false;
  }
  check(!alive, "browser process remains after close");
};
