// Shapes of text that are secrets with near certainty. Used to mask tool results and to refuse storing them.
// Each rule matches a whole secret so that it can be replaced by one marker.

interface Rule {
  name: string;
  pattern: RegExp;
}

const rules: readonly Rule[] = [
  {
    name: "private-key",
    pattern:
      /-----BEGIN (?:[A-Z ]{0,64}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END (?:[A-Z ]{0,64}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|$)/g,
  },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    name: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g,
  },
  {
    name: "provider-key",
    pattern: /\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  { name: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "google-key", pattern: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { name: "gitlab-token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { name: "npm-token", pattern: /\bnpm_[A-Za-z0-9]{36,}\b/g },
  { name: "stripe-token", pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { name: "vendor-key", pattern: /\b(?:gsk_|xai-|hf_)[A-Za-z0-9]{20,}\b/g },
  { name: "slack-app-token", pattern: /\bxapp-[A-Za-z0-9-]{20,}\b/g },
  {
    name: "aws-secret-key",
    pattern:
      /\baws_secret_access_key[ \t]*[=:][ \t]*["']?[A-Za-z0-9/+=]{40}["']?/gi,
  },
  { name: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}=*/gi },
  {
    name: "basic-credentials",
    pattern: /\bBasic[ \t]+[A-Za-z0-9+/]{8,}={0,2}/gi,
  },
  {
    name: "jwt",
    pattern:
      /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    name: "url-password",
    pattern:
      /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,63}:\/\/[^\s/:@]*:[^\s/@]{1,}@/gi,
  },
];

export interface Redaction {
  text: string;
  masked: number;
}

function compile(extra: readonly string[]): Rule[] {
  const compiled: Rule[] = [...rules];
  for (const source of extra) {
    try {
      compiled.push({ name: "custom", pattern: new RegExp(source, "g") });
    } catch {
      // A pattern that does not compile is reported by the settings check of the guard feature, not here.
    }
  }
  return compiled;
}

/** Replaces every secret-shaped part by `[masked:<kind>]`. `extra` holds more regular expressions from the settings. */
export function redactSecrets(
  text: string,
  extra: readonly string[] = [],
): Redaction {
  let masked = 0;
  let result = text;
  for (const rule of compile(extra)) {
    result = result.replace(rule.pattern, () => {
      masked++;
      return `[masked:${rule.name}]`;
    });
  }
  return { text: result, masked };
}

export function holdsSecret(
  text: string,
  extra: readonly string[] = [],
): boolean {
  return redactSecrets(text, extra).masked > 0;
}

/** Values that say where a secret is, or stand in for one. Text about credentials is full of them. */
const standIn = [
  String.raw`process\.env(?:\.\w+|\[)`,
  String.raw`os\.environ(?:\.get\(|\[)?`,
  String.raw`env\.[A-Za-z_]\w*`,
  String.raw`\$\{[A-Za-z_]\w*\}`,
  String.raw`\$[A-Za-z_]\w*`,
  String.raw`\{\{[^}\n]*\}\}`,
  String.raw`\[(?:redacted|filtered|hidden|masked:[a-z-]+)\]`,
  "redacted|filtered|bearer|changeme|placeholder|example|none|null|undefined|true|false",
].join("|");
// The stand-in must be the whole value: "process.env.X||hunter2" still holds a password.
const notStandIn = String.raw`(?!(?:${standIn})(?:;?(?:[\s"'\x60<>,}\])\\]|$)))`;
const tail = String.raw`[^\s"'<>,}\])]`;
const quoted = (quote: string) =>
  String.raw`${quote}(?!(?:${standIn})${quote})(?=[^\s<${quote}])(?:\\[^\r\n]|[^${quote}\\\r\n]){6,256}${quote}`;
// A bare value may follow a quote that was escaped or never closed.
const value = String.raw`(?:${quoted('"')}|${quoted("'")}|(?:\\{0,2}["'])?${notStandIn}${tail}{6,256})`;
const assignment = String.raw`(?:(?<![A-Za-z0-9])(?:bearer|token|api[_-]?key|secret|password|passwd|pwd)\\{0,2}["']?\s*[=:]\s*|\bauthorization\s*:\s*bearer\s+)${value}`;
const everyAssignment = new RegExp(assignment, "gi");
const oneAssignment = new RegExp(assignment, "i");
const keyAndValue = /^([^"'\r\n]*["']\s*[=:]\s*)(["'])[^\r\n]*\2$/;

/**
 * Whether a password or token is written out next to its name. Such words also stand in program code, so tool results
 * are not masked by this rule; it is for text that is kept or handed on.
 */
export const holdsAssignment = (text: string): boolean => oneAssignment.test(text);
export const maskAssignments = (text: string): string =>
  text.replace(everyAssignment, (found) => {
    // JSON stays JSON.
    const [, key, quote] = keyAndValue.exec(found) ?? [];
    return key ? `${key}${quote}[masked:assignment]${quote}` : "[masked:assignment]";
  });

const environment = /\b([A-Z][A-Z0-9_]*)=([^\s'"]+)/g;
/** Hides the values of environment variables whose name speaks of a credential. */
export const maskEnvironment = (text: string): string =>
  text.replace(environment, (all, name: string) => (/API_KEY|SECRET|TOKEN|PASSWORD|AUTH/.test(name.slice(1)) ? `${name}=[masked:environment]` : all));

/**
 * Shorter keys of the same vendors than the rules above accept. Only for text that an advisor reads and nobody keeps,
 * where masking a word too many costs nothing.
 */
const shortKeys = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,})/g;
export const maskShortKeys = (text: string): string => text.replace(shortKeys, "[masked:key]");
