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
function matches(pattern: string, text: string): boolean {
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
  if (!commands.has(words[0] ?? "")) return undefined;
  const spelling = words.join(" ");
  return { spelling, plain: spelling.replace(/["']/g, "") };
}

const strength = { allow: 0, ask: 1, deny: 2 };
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
