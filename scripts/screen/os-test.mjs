import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { focusGuard, ownsFixture } from "./mac/focus.mjs";
const [, , platform, name] = process.argv;
export function missing(message) {
  console.error("NOT-VERIFIED: " + message);
  process.exitCode = 77;
}
const lsappinfo = "/usr/bin/lsappinfo";
const first = (text) => text.trim().split("\n")[0].trimEnd();
function front() {
  const info = (...args) =>
    execFileSync(lsappinfo, args, { encoding: "utf8" }).trim();
  return first(info("info", "-only", "name", info("front")));
}
if (platform === "x11" || platform === "wayland") {
  if (process.env.NUMARU_SCREEN_LINUX_SSH)
    process.exitCode = (await import("./linux/remote.mjs")).run(platform, name);
  else missing("NUMARU_SCREEN_LINUX_SSH is not set");
} else if (platform === "windows") {
  process.exitCode = (await import("./windows/remote.mjs")).run(platform, name);
} else if (platform === "mac" && process.platform === "darwin") {
  const { scenario } = await import("./mac/scenarios.mjs");
  const { leftovers, domain } = await import("./mac/gui.mjs");
  const before = front();
  console.log("before: " + before);
  assert.ok(before);
  const guard = focusGuard(name, before, (label, now, pid) =>
    ownsFixture(execFileSync, domain, label, now, pid),
  );
  let failure;
  // Sample synchronously so an old sample cannot arrive after a notification.
  const watch = setInterval(() => {
    try {
      guard.observe(front());
    } catch (error) {
      clearInterval(watch);
      console.error("STOPPED: " + error.message);
      failure = guard.abort(error);
    }
  }, 150);
  try {
    await scenario(name, missing, guard);
  } catch (error) {
    failure ??= error;
  } finally {
    clearInterval(watch);
  }
  const after = await guard.afterClose(front);
  console.log("after: " + after);
  const left = leftovers();
  console.log("launchd test jobs still loaded: " + left.length);
  assert.ok(before && after);
  guard.finish(after, !failure && !process.exitCode);
  if (failure !== undefined) throw failure;
  console.log("focus changes: 0");
  assert.equal(left.length, 0, "launchd test jobs left behind");
  if (!process.exitCode) console.log("PASS " + name);
} else missing("Requires a real " + platform + " desktop");
