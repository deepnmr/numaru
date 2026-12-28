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
  { name: "stripe-token", pattern: /\b[rs]k_live_[A-Za-z0-9]{16,}\b/g },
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
