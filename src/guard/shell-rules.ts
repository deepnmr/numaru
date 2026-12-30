import { isRecord, readJsonFile } from "../core/private-files.ts";
import type { GuardService } from "../services.ts";

type Verdict = ReturnType<GuardService["shellVerdict"]>;
type Action = Verdict["action"];
export interface Rule {
  tool: string;
  match?: string;
  action: Action;
}

function action(value: unknown): value is Action {
  return value === "deny" || value === "ask" || value === "allow";
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validRule(value: unknown): value is Rule {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) =>
      ["tool", "match", "action"].includes(key),
    ) &&
    nonempty(value.tool) &&
    (value.match === undefined || nonempty(value.match)) &&
    action(value.action)
  );
}

// Do not silently discard malformed restrictions. Installation also refuses to overwrite them.
export function permissions(config: Record<string, unknown>): {
  rules: Rule[];
  default: Action;
} {
  const p = config.permissions === undefined ? {} : config.permissions;
  if (
    !isRecord(p) ||
    Object.keys(p).some(
      (key) => !["rules", "default", "confirmTimeoutSeconds"].includes(key),
    )
  )
    throw new Error("Invalid permissions section");
  const rules: unknown = p.rules === undefined ? [] : p.rules;
  const fallback = p.default === undefined ? "allow" : p.default;
  const timeout = p.confirmTimeoutSeconds;
  if (
    !Array.isArray(rules) ||
    !rules.every(validRule) ||
    !action(fallback) ||
    (timeout !== undefined &&
      (typeof timeout !== "number" ||
        !Number.isInteger(timeout) ||
        timeout < 5 ||
        timeout > 3600))
  )
    throw new Error("Invalid permission settings");
  return { rules, default: fallback };
}

// Only '*' and '?' are special. Backtrack to the most recent star, never build a user-controlled regexp.
export function matches(pattern: ArrayLike<string>, text: ArrayLike<string>): boolean {
  let i = 0,
    j = 0,
    star = -1,
    start = 0;
  while (j < text.length) {
    if (pattern[i] === "*") {
      star = i++;
      start = j;
    } else if (pattern[i] === "?" || pattern[i] === text[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++start;
    } else return false;
  }
  while (pattern[i] === "*") i++;
  return i === pattern.length;
}

export const privatePaths = [
  "*/.env", "*/.env.*", "*/*.key", "*/*.pem", "*/*.p12", "*/*.pfx", "*/*.ppk",
  "*/id_rsa", "*/id_ed25519", "*/id_ecdsa", "*/id_dsa", "*/.ssh/*", "*/.gnupg/*",
  "*/auth.json", "*/mcp-auth.json", "*/models.json", "*/opened-tokens/*",
  "*/.aws/*", "*/.azure/*", "*/.config/gcloud/*", "*/.kube/*",
  "*/.docker/config.json", "*/.npmrc", "*/.netrc",
] as const;

// Only literal paths visible in the command. This is not process confinement.
export function mentionsPrivatePath(command: string): boolean {
  const words = command.replaceAll("\\", "/").replace(/["']/g, "").split(/[\s;|&<>()=]+/);
  return words.some((word) => word !== "" && privatePaths.some((pattern) =>
    matches(pattern, "/" + word) ||
    (pattern.endsWith("/*") && matches(pattern.slice(0, -2), "/" + word)),
  ));
}

// A positive grammar, not a blacklist of wrappers. Unknown executables never borrow
// a narrow allow exception. This proves syntax only, not what a program does with argv.
const commands = new Set(
  (
    "echo printf true false pwd ls cat head tail wc cut tr grep rg diff cmp sort uniq mkdir touch cp mv rm rmdir chmod " +
    "git npm npx pnpm yarn bun deno cargo rustc go make cmake tsc eslint prettier test date uname whoami id du df stat file which sleep"
  ).split(" "),
);

// gh and curl count as known only in reading forms: every flag must be on the list of its command, so a flag
// that writes a file, sends a body, changes the method or opens a browser keeps the command unproven, as before.
// A trailing ":" marks a flag that takes the next word. Combined short flags and "--" are never read for gh.
const output = "-q: --jq: --json: -t: --template:";
const repo = "-R: --repo:";
const search = `--app: --archived --assignee: --author: --author-date: --author-email: --author-name: -B: --base: --checks: --closed: --commenter: --comments: --committer: --committer-date: --committer-email: --committer-name: --created: --draft --extension: --filename: --followers: --forks: --good-first-issues: --hash: -H: --head: --help-wanted-issues: --include-forks: --include-prs --interactions: --involves: --label: --language: --license: -L: --limit: --locked --match: --mentions: --merge --merged --merged-at: --milestone: --no-assignee --no-label --no-milestone --no-project --number-topics: --order: --owner: --parent: --project: --reactions: ${repo} --review: --review-requested: --reviewed-by: --size: --sort: --stars: --state: --team-mentions: --topic: --tree: --updated: --visibility: ${output}`;
const ghReading: Record<string, string> = {
  "pr view": `-c --comments ${output} ${repo}`,
  "pr list": `--app: -a: --assignee: -A: --author: -B: --base: -d --draft -H: --head: -l: --label: -L: --limit: -S: --search: -s: --state: ${output} ${repo}`,
  "pr diff": `--color: -e: --exclude: --name-only --patch ${repo}`,
  "pr checks": `--fail-fast -i: --interval: --required --watch ${output} ${repo}`,
  "pr status": `-c --conflict-status ${output} ${repo}`,
  "issue view": `-c --comments ${output} ${repo}`,
  "issue list": `--app: -a: --assignee: -A: --author: -l: --label: -L: --limit: --mention: -m: --milestone: -S: --search: -s: --state: --type: ${output} ${repo}`,
  "issue status": `${output} ${repo}`,
  "run view": `-a: --attempt: --exit-status -j: --job: --log --log-failed -v --verbose ${output} ${repo}`,
  "run list": `-a --all -b: --branch: -c: --commit: --created: -e: --event: -L: --limit: -s: --status: -u: --user: -w: --workflow: ${output} ${repo}`,
  "run watch": `--compact --exit-status -i: --interval: ${repo}`,
  "release view": `${output} ${repo}`,
  "release list": `--exclude-drafts --exclude-pre-releases -L: --limit: -O: --order: ${output} ${repo}`,
  "repo view": `-b: --branch: ${output}`,
  "repo list": `--archived --fork -l: --language: -L: --limit: --no-archived --source --topic: --visibility: ${output}`,
  "workflow view": `-r: --ref: -y --yaml ${repo}`,
  "workflow list": `-a --all -L: --limit: ${output} ${repo}`,
  "search code": search,
  "search commits": search,
  "search issues": search,
  "search prs": search,
  "search repos": search,
  // GET only: without -X, -f, -F or --input gh sends no body and no other method.
  api: "--hostname: -i --include --paginate -p: --preview: --silent --slurp -q: --jq: -t: --template:",
};
// curl takes no --name=value form. -o, -D and -X pass only with the values that write nothing and change nothing.
const curlReading = "-s --silent -S --show-error -f --fail --fail-with-body --fail-early -L --location -I --head -i --include --compressed --no-progress-meter -N --no-buffer -v --verbose -4 --ipv4 -6 --ipv6 -g --globoff -q --disable --http1.1 --http2 --retry-all-errors -m: --max-time: --connect-timeout: --retry: --retry-delay: --retry-max-time: -A: --user-agent: -r: --range: --max-filesize: --max-redirs: --proto: --proto-redir: -H: --header: -w: --write-out: -o: --output: -D: --dump-header: -X: --request: --url:";

function flags(spec: string): Map<string, boolean> {
  return new Map(spec.split(" ").map((flag) => [flag.replace(/:$/, ""), flag.endsWith(":")]));
}
const ghFlags = new Map(Object.entries(ghReading).map(([name, spec]) => [name, flags(spec)]));
const curlFlags = flags(curlReading);
const address = /^https?:\/\//i;

function curlValue(flag: string, value: string): boolean {
  if (["-o", "--output"].includes(flag)) return value === "/dev/null";
  if (["-D", "--dump-header"].includes(flag)) return value === "-";
  if (["-X", "--request"].includes(flag)) return value === "GET" || value === "HEAD";
  if (flag === "--url") return address.test(value);
  // @file reads a file into the request or the format; %output{} writes one; an override header changes the method.
  if (["-H", "--header"].includes(flag)) return !value.startsWith("@") && !/^\s*x-(http-)?method(-override)?\s*:/i.test(value);
  if (["-w", "--write-out"].includes(flag)) return !value.startsWith("@") && !/%output/i.test(value);
  return true;
}

function curlReads(args: readonly string[]): boolean {
  if (args.length === 1 && ["--version", "-V"].includes(args[0]!)) return true;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (!arg.startsWith("-")) {
      if (!address.test(arg)) return false;
      continue;
    }
    const takes = curlFlags.get(arg);
    if (takes === undefined) {
      if (!/^-[A-Za-z0-9]{2,}$/.test(arg) || [...arg.slice(1)].some((c) => curlFlags.get("-" + c) !== false)) return false;
    } else if (takes) {
      const value = args[++at];
      if (value === undefined || !curlValue(arg, value)) return false;
    }
  }
  return true;
}

function ghReads(args: readonly string[]): boolean {
  if (args.length === 1 && ["--version", "version"].includes(args[0]!)) return true;
  const api = args[0] === "api";
  const known = ghFlags.get(api ? "api" : args.slice(0, 2).join(" "));
  if (!known) return false;
  for (let at = api ? 1 : 2; at < args.length; at++) {
    const arg = args[at]!;
    if (!arg.startsWith("-")) {
      if (api && (arg === "graphql" || arg.includes("://"))) return false;
      continue;
    }
    const [name, value] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const takes = known.get(name);
    if (takes === undefined || (!takes && value !== undefined)) return false;
    if (takes && value === undefined && (args[++at] ?? "-").startsWith("-")) return false;
  }
  return true;
}

const readers: Record<string, (args: readonly string[]) => boolean> = { gh: ghReads, curl: curlReads };

function simple(
  command: string,
): { spelling: string; plain: string } | undefined {
  if (command.includes("\n")) return undefined;
  const words: string[] = [];
  let word = "",
    quote = "";
  for (const c of command) {
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "'" || c === '"') return undefined;
      else if (quote === '"' && /[$`\\]/.test(c)) return undefined;
    } else if (c === " ") {
      if (word) words.push(word);
      word = "";
      continue;
    } else if (c === "'" || c === '"') quote = c;
    else if (!/[A-Za-z0-9_.,:@%+/=-]/.test(c)) return undefined;
    word += c;
  }
  if (quote) return undefined;
  if (word) words.push(word);
  const first = words[0] ?? "";
  if (!commands.has(first) && !readers[first]?.(words.slice(1).map((w) => w.replace(/["']/g, ""))))
    return undefined;
  const spelling = words.join(" ");
  return { spelling, plain: spelling.replace(/["']/g, "") };
}

export const strength = { allow: 0, ask: 1, deny: 2 };
function stricter(left: Action, right: Action): Action {
  return strength[left] >= strength[right] ? left : right;
}

export function shellVerdict(
  command: string,
  rules: readonly Rule[],
  defaults: Action = "allow",
): Verdict {
  if (
    command.length > 8000 ||
    command.split("\n").length > 80 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command.replaceAll("\n", ""))
  )
    return {
      action: "deny",
      reason: "Command exceeds display limits or has hidden characters",
    };
  if (mentionsPrivatePath(command))
    return { action: "deny", reason: "Private file path (deny)" };
  const parsed = simple(command);
  let fallback = defaults,
    specificity = -1;
  let matched: Action | undefined;
  let uncertain: Action | undefined;
  for (const rule of rules) {
    if (!matches(rule.tool, "bash")) continue;
    const { match, action } = rule;
    if (match === undefined) {
      const length = rule.tool.replace(/[?*]/g, "").length;
      if (length > specificity) {
        specificity = length;
        fallback = action;
      } else if (length === specificity) fallback = stricter(fallback, action);
      continue;
    }
    if (action === "allow") {
      if (match === "*" || (parsed && matches(match, parsed.spelling)))
        matched ??= "allow";
      continue;
    }
    if (
      matches(match, command) ||
      (parsed &&
        (matches(match, parsed.spelling) || matches(match, parsed.plain)))
    ) {
      matched = stricter(matched ?? "allow", action);
    } else if (!parsed || /[;&|()$`<>\\]|[^\x20-\x7e]/.test(command)) {
      // The engine also checks inner commands, even inside some quoted arguments.
      // Failure to enumerate every such spelling cannot rule out a restriction.
      uncertain = stricter(uncertain ?? "allow", action);
    }
  }
  let result = matched ?? fallback;
  if (
    !parsed &&
    matched !== "allow" &&
    !(matched === undefined && specificity >= 0 && fallback === "allow")
  ) {
    result = stricter(result, stricter(fallback, "ask"));
  }
  if (uncertain) result = stricter(result, uncertain);
  return {
    action: result,
    reason:
      uncertain || (!parsed && result !== "allow")
        ? "Cannot prove shell permission"
        : matched
          ? "Matched bash permission rule"
          : specificity >= 0
            ? "Bash tool default"
            : "Default permission",
  };
}

// Read through on every call: even a replacement preserving mtime must invalidate an allow.
export function fileVerdict(path: string, command: string): Verdict {
  try {
    const config = readJsonFile(path);
    if (isRecord(config)) {
      const p = permissions(config);
      return shellVerdict(command, p.rules, p.default);
    }
  } catch {
    /* Never put JSON fragments from a settings error in a tool result. */
  }
  return {
    action: "deny",
    reason: "Cannot read valid permissions from " + path,
  };
}
