import { join } from "node:path";
import { homedir } from "node:os";
import { open } from "./backend.ts";
import { existsSync } from "node:fs";
import { build, digest, helperName } from "./platform/macos.ts";
const admin = async () => {};
export const prepare: Partial<
  Record<NodeJS.Platform, (root: string) => Promise<void>>
> = {
  darwin: async (root) => diagnose(root, true),
  linux: async (root) => (await import("./platform/linux.ts")).prepare(root),
  win32: async (root) => diagnose(root),
};
async function diagnose(root: string, guide = false) {
  const mac = process.platform === "darwin";
  const describe = () => {
    const file = join(root, "screen", helperName);
    console.log("Helper: " + file);
    console.log(
      "Start route: temporary launchd job in gui/" + process.getuid?.(),
    );
    console.log(
      "SHA-256: " + (existsSync(file) ? digest(file) : "not installed"),
    );
  };
  const backend = await open(root, admin, () => {}).catch((error: unknown) => {
    if (mac) {
      describe();
      console.log("Non-prompting probe: not run");
    }
    throw error;
  });
  const signal = new AbortController().signal;
  try {
    if (mac) describe();
    const hello = await backend.request(
      "hello",
      { platform: process.platform, clientBuild: "1" },
      signal,
    );
    if (!hello.ok) throw Error(hello.error.reason);
    const r = await backend.request("probe", {}, signal);
    if (!r.ok) throw Error(r.error.code);
    if (mac && !guide)
      console.log("Non-prompting probe: " + JSON.stringify(r.data));
    const { holder, rights, blockedReason } = r.data;
    if (!guide)
      console.log(
        "Screen: " +
          (blockedReason ?? "local") +
          "; responsible process: " +
          holder,
      );
    for (const right of rights)
      console.log(
        guide
          ? "System Settings > Privacy & Security > " +
              right.setting +
              ": allow " +
              holder
          : right.setting + ": " + right.state,
      );
  } finally {
    await backend.close();
  }
}
export async function main(args: string[], root = join(homedir(), ".numaru")) {
  if (
    args[0] === "build-helper" &&
    (args.length === 1 || (args.length === 2 && args[1] === "--force"))
  ) {
    if (process.platform !== "darwin")
      throw Error("Building the helper is only supported on macOS.");
    const force = args[1] === "--force";
    if (force)
      console.warn(
        "Updating the ad-hoc screen helper requires granting Accessibility and Screen Recording again.",
      );
    console.log(await build(join(root, "screen"), admin, undefined, force));
    return;
  }
  if (args.length === 1) {
    switch (args[0]) {
      case "prepare": {
        const run = prepare[process.platform];
        if (!run)
          throw Error("Screen preparation not built yet in this installation.");
        await run(root);
        return;
      }
      case "status":
        await diagnose(root);
        return;
    }
  }
  throw Error("Usage: nmr screen status | build-helper [--force] | prepare");
}
