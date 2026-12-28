import { isAbsolute, resolve } from "node:path";

const launchCwd = process.cwd();

/** Marks a helper process numaru started itself: "worker" is the resident Kibitzer, "off" runs without one. */
export const kibitzerRole = "NUMARU_KIBITZER";

/** Set in the processes that carry out delegated work: a graph node or a team member. */
export const workerRole = "NUMARU_WORKER";

/** Set in the processes of the background jobs over the memory: "facts" picks facts, "tidy" reflects or dreams. */
export const memoryRole = "NUMARU_MEMORY_JOB";

/** Flags of this process that also bind the processes it starts. The first group takes a value. */
const inheritedValues = ["--agent-dir", "--exclude-tools", "-xt"];
const inheritedSwitches = ["--approve", "-a", "--no-approve", "-na", "--offline", "--no-mcp", "--no-context-files", "-nc", "--yolo"];

export function inheritedFlags(argv = process.argv): string[] {
  const flags: string[] = [];
  for (let i = 2; i < argv.length && argv[i] !== "--"; i++) {
    const [name = "", value] = argv[i]!.split(/=(.*)/s);
    if (inheritedValues.includes(name)) {
      const given = value ?? argv[++i];
      if (given !== undefined) flags.push(name, name === "--agent-dir" ? resolve(launchCwd, given) : given);
    } else if (inheritedSwitches.includes(argv[i]!)) flags.push(argv[i]!);
  }
  return flags;
}

/** Replays the absolute runtime and entry of the product launcher, preserving its product layer environment.
 * Extra layer flags are inherited from argv so providers supplied by a higher layer remain available.
 */
export function launchInvocation(
  role: "worker" | "off",
  argv = process.argv,
  extra: readonly string[] = ["--no-session", "--no-context-files"],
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
      ...extra,
    ],
    env,
  };
}
