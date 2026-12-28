import { isAbsolute, resolve } from "node:path";

const launchCwd = process.cwd();

/** Marks a helper process numaru started itself: "worker" is the resident Kibitzer, "off" runs without one. */
export const kibitzerRole = "NUMARU_KIBITZER";

/** Replays the absolute runtime and entry of the product launcher, preserving its product layer environment.
 * Extra layer flags are inherited from argv so providers supplied by a higher layer remain available.
 */
export function launchInvocation(
  role: "worker" | "off",
  argv = process.argv,
): {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
} {
  const entry = argv[1];
  if (!entry || !isAbsolute(entry))
    throw new Error("Cannot resolve the current nmr launcher entry.");
  const layers: string[] = [];
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--layer" && argv[i + 1])
      layers.push("--layer", resolve(launchCwd, argv[++i]!));
    else if (argv[i]?.startsWith("--layer="))
      layers.push("--layer", resolve(launchCwd, argv[i]!.slice(8)));
  }
  const env: NodeJS.ProcessEnv = { ...process.env, [kibitzerRole]: role };
  // The engine normalizes public launcher variables on startup. Restore their public spelling for its next entry.
  if (env.PI_PRODUCT_LAYER) env.MITDOL_PRODUCT_LAYER = env.PI_PRODUCT_LAYER;
  if (env.PI_PRODUCT_LAYERS) env.MITDOL_PRODUCT_LAYERS = env.PI_PRODUCT_LAYERS;
  delete env.MITDOL_OPENED_SESSION;
  delete env.MITDOL_OPENED_SESSION_TOKEN_FD;
  return {
    command: process.execPath,
    args: [
      ...process.execArgv.filter((arg) => arg === "--experimental-strip-types"),
      entry,
      ...layers,
      ...(layers.length && argv.includes("--trust-layer") ? ["--trust-layer"] : []),
      "--no-session",
      "--no-context-files",
    ],
    env,
  };
}
