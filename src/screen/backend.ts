import { transport } from "./transport.ts";
import { loadPart } from "../core/reinstall.ts";
import type { Input, Op, Reply, Release, StopReason } from "./wire.ts";
export interface ScreenBackend {
  request<K extends Op>(
    op: K,
    args: Input[K],
    signal: AbortSignal,
  ): Promise<Reply[K]>;
  stop(reason: StopReason): Promise<Release>;
  close(): Promise<void>;
}
export type CheckCommand = (file: string, args: string[]) => Promise<void>;
export interface Launcher {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  startupFailure?: string;
  connect?: (fault: (released: boolean) => void) => Promise<ScreenBackend>;
}
export type BuildLauncher = (
  root: string,
  check: CheckCommand,
) => Promise<Launcher>;
export const launchers: Partial<Record<NodeJS.Platform, BuildLauncher>> = {
  darwin: async (root, check) =>
    (await loadPart("The screen helper", () => import("./platform/macos.ts"))).launcher(root, check),
  linux: async (root, check) =>
    (await loadPart("The screen helper", () => import("./platform/linux.ts"))).launcher(root, check),
  win32: async (root, check) =>
    (await loadPart("The screen helper", () => import("./platform/windows.ts"))).launcher(root, check),
};
export async function open(
  root: string,
  check: CheckCommand,
  fault: (released: boolean) => void,
  os: NodeJS.Platform = process.platform,
): Promise<ScreenBackend> {
  const prepare = launchers[os];
  if (!prepare) throw Error("UnsupportedOS");
  if (
    process.env.SSH_CONNECTION ||
    process.env.SSH_CLIENT ||
    process.env.SSH_TTY
  )
    throw Error("RemoteSession");
  const launch = await prepare(root, check);
  if (launch.connect) return launch.connect(fault);
  await check(launch.file, launch.args);
  return transport(launch, fault);
}
