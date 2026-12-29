// Reading public repositories and pages for a helper that has no shell: gh and curl run as a program with its
// arguments, never through a shell. Only reading forms pass; nothing writes files, uploads or reaches private hosts.
import { execFile } from "node:child_process";
import { checkAddress, type Resolver, resolveAddresses } from "../core/address.ts";

export type Program = "gh" | "curl";
export interface Remote {
  program: Program;
  args: string[];
  timeout_seconds?: number;
}
export class Refused extends Error {}

export const curlFlags = new Set(["-f", "--fail", "--fail-with-body", "-I", "--head", "-L", "--location", "--compressed", "--no-progress-meter", "-s", "--silent", "-S", "--show-error"]);
const curlValues = new Set(["--connect-timeout", "--max-time", "--retry", "--retry-delay", "-A", "--user-agent"]);
const searchKinds = new Set(["code", "commits", "issues", "prs", "repos"]);
const searchFlags = new Set(["--archived", "--include-forks"]);
const searchValues = new Set(["--extension", "--filename", "--language", "--limit", "--match", "--order", "--owner", "--repo", "--sort", "--state", "--updated", "--visibility", "--json", "--jq", "--template"]);
const viewValues = new Set(["--json", "--jq", "--repo", "--template"]);
const apiFlags = new Set(["--include", "--paginate", "--slurp"]);
const apiValues = new Set(["--hostname", "--jq", "--template"]);
const none = new Set<string>();
const following = new Set(["-L", "--location"]);
const maxRedirects = 10;
const maxBytes = 50 * 1024;
const maxLines = 2000;

const refuse = (why: string): never => {
  throw new Refused(`Refused: ${why}. remote_read takes only reading requests: gh search, repo view, issue or pr view, release view or list, api GET; curl of one https:// address.`);
};

/** Flags from the lists, a value after each valued flag, and at most `positionals` other words. */
function words(args: readonly string[], flags: Set<string>, values: Set<string>, positionals: number): void {
  let seen = 0;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (!arg.startsWith("-")) {
      if (++seen > positionals) refuse(`too many arguments: ${arg}`);
    } else if (values.has(arg)) {
      if (args[++at] === undefined) refuse(`${arg} needs a value`);
    } else if (!flags.has(arg)) refuse(`${arg} is not a reading flag`);
  }
}

const addressAt = (args: readonly string[]) => args.flatMap((arg, at) => (arg.startsWith("https://") && !curlValues.has(args[at - 1] ?? "") ? [at] : []));

/** Throws Refused unless the request only reads. */
export function plan({ program, args }: Pick<Remote, "program" | "args">): void {
  // The schema of the tool does not name the programs, so nothing before this line has looked.
  if (program !== "gh" && program !== "curl") refuse(`${JSON.stringify(program)} is not one of its programs, which are gh and curl`);
  if (args.length === 1 && args[0] === "--version") return;
  if (program === "curl") {
    const found = addressAt(args);
    if (found.length !== 1) refuse("curl needs exactly one https:// address");
    words(args.filter((_arg, at) => at !== found[0]), curlFlags, curlValues, 0);
    return;
  }
  const [command, sub, ...rest] = args;
  if (command === "search" && searchKinds.has(sub ?? "")) return words(rest, searchFlags, searchValues, 1);
  if (command === "repo" && sub === "view") return words(rest, none, viewValues, 1);
  if ((command === "issue" || command === "pr") && sub === "view") return words(rest, new Set(["--comments"]), viewValues, 1);
  if (command === "release" && (sub === "view" || sub === "list")) return words(rest, none, viewValues, 1);
  if (command !== "api" || sub === undefined || sub === "graphql" || sub.startsWith("-")) refuse(`gh ${[command, sub].filter(Boolean).join(" ")} is not a reading command`);
  // A whole address would let gh carry the token elsewhere.
  if (sub!.includes("://")) refuse("gh api takes a path, not an address");
  words(rest, apiFlags, apiValues, 0);
}

/** One word as the shell would read it, for the permission rules. */
export const shellWord = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export interface Runner {
  (program: Program, args: readonly string[], options: { cwd: string; timeoutMs: number; signal: AbortSignal | undefined }): Promise<{ stdout: string; stderr: string }>;
}
const environment = () => ({ ...process.env, GH_PAGER: "cat", GH_PROMPT_DISABLED: "1", GIT_PAGER: "cat", PAGER: "cat", NO_COLOR: "1" });
export const runProgram: Runner = (program, args, { cwd, timeoutMs, signal }) =>
  new Promise((resolve, reject) => {
    execFile(program, args, { cwd, encoding: "utf8", maxBuffer: 512 * 1024, timeout: timeoutMs, signal, windowsHide: true, env: environment() }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${program} failed: ${stderr.trim() || error.message}`));
      else resolve({ stdout, stderr });
    });
  });

/** The head of the text, cut to the same limits as other tool results. */
export function capped(text: string): string {
  const lines = text.split("\n");
  if (Buffer.byteLength(text) <= maxBytes && lines.length <= maxLines) return text;
  let kept = lines.slice(0, maxLines - 1).join("\n");
  if (Buffer.byteLength(kept) > maxBytes) kept = Buffer.from(kept).subarray(0, maxBytes - 200).toString("utf8").replace(/\uFFFD$/, "");
  return `${kept}\n[truncated: ${kept.split("\n").length} of ${lines.length} lines, ${Buffer.byteLength(kept)} of ${Buffer.byteLength(text)} bytes. Narrow the request before trying again.]`;
}

const marker = "\u001eremote-read:";

/** Runs a reading request. Every address curl goes to, also after a redirect, is checked to be public and pinned. */
export async function remoteRead(request: Remote, cwd: string, signal?: AbortSignal, run: Runner = runProgram, resolver: Resolver = resolveAddresses): Promise<string> {
  plan(request);
  const timeoutMs = Math.min(Math.max(request.timeout_seconds ?? 30, 1), 120) * 1000;
  const join = ({ stdout, stderr }: { stdout: string; stderr: string }) => [stdout.trim(), stderr.trim()].filter(Boolean).join("\n") || "(no output)";
  if (request.program === "gh") {
    const at = request.args.indexOf("--hostname");
    if (at >= 0) await publicHost(`https://${request.args[at + 1]}/`, resolver);
    return capped(join(await run("gh", request.args, { cwd, timeoutMs, signal })));
  }
  if (request.args[0] === "--version") return capped(join(await run("curl", request.args, { cwd, timeoutMs, signal })));
  const follow = request.args.some((arg) => following.has(arg));
  const index = addressAt(request.args)[0]!;
  let address = request.args[index]!;
  for (let hop = 0; ; hop++) {
    const { url, pin } = await publicHost(address, resolver);
    const args = [
      "--disable",
      ...request.args.flatMap((arg, at) => (at === index ? [url.href] : following.has(arg) ? [] : [arg])),
      "--proto", "=https",
      "--resolve", pin,
      "--write-out", `${marker}%{http_code} %{redirect_url}`,
    ];
    const result = await run("curl", args, { cwd, timeoutMs, signal });
    const cut = result.stdout.lastIndexOf(marker);
    const [code = "", next = ""] = (cut < 0 ? "" : result.stdout.slice(cut + marker.length)).split(" ");
    const body = cut < 0 ? result.stdout : result.stdout.slice(0, cut);
    const moved = /^3\d\d$/.test(code) && next.trim() !== "";
    if (!moved) return capped(join({ stdout: body, stderr: result.stderr }));
    if (!follow) return capped(`${join({ stdout: body, stderr: result.stderr })}\n(HTTP ${code}: moved to ${next.trim()}; add -L to follow it.)`);
    if (hop + 1 >= maxRedirects) refuse(`more than ${maxRedirects} redirects`);
    address = next.trim();
    if (!address.startsWith("https://")) refuse(`a redirect leaves https: ${address}`);
  }
}

async function publicHost(address: string, resolver: Resolver): Promise<{ url: URL; pin: string }> {
  let checked: Awaited<ReturnType<typeof checkAddress>>;
  try {
    checked = await checkAddress(address, resolver);
  } catch (error) {
    return refuse(`${address} is not a public address (${error instanceof Error ? error.message : String(error)})`);
  }
  const { url, address: ip, family } = checked;
  const port = url.port || "443";
  return { url, pin: `${url.hostname.replace(/^\[|\]$/g, "")}:${port}:${family === 6 ? `[${ip}]` : ip}` };
}
