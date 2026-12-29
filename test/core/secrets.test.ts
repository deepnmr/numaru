import { expect, test } from "bun:test";
import { holdsSecret, maskEnvironment, maskShortKeys, redactSecrets } from "../../src/core/secrets.ts";

// Test values are built from parts so that this file itself holds no secret-shaped string.
const join = (...parts: string[]) => parts.join("");
const samples: [string, string][] = [
  ["google-key", join("AI", "za", "a".repeat(35))],
  ["gitlab-token", join("gl", "pat-", "a".repeat(20))],
  ["npm-token", join("npm", "_", "a".repeat(36))],
  ["stripe-token", join("sk", "_live_", "a".repeat(24))],
  ["stripe-token", join("rk", "_test_", "a".repeat(24))],
  ["vendor-key", join("hf", "_", "a".repeat(24))],
  ["vendor-key", join("gsk", "_", "a".repeat(24))],
  ["vendor-key", join("xai", "-", "a".repeat(24))],
  ["slack-app-token", join("xapp", "-", "a".repeat(24))],
  ["aws-secret-key", join("aws_secret_access_key", " = ", "a".repeat(40))],
  [
    "private-key",
    join(
      "-----BEGIN PGP PRIVATE",
      " KEY BLOCK-----\nexample\n-----END PGP PRIVATE",
      " KEY BLOCK-----",
    ),
  ],
  ["url-password", join("https://", ":", "example-password", "@example.com")],
  ["bearer-token", join("bEaReR ", "q".repeat(32))],
  ["basic-credentials", join("Basic ", "Y".repeat(24))],
  [
    "private-key",
    join(
      "-----BEGIN RSA PRIV",
      "ATE KEY-----\nMIIEabc\n-----END RSA PRIV",
      "ATE KEY-----",
    ),
  ],
  ["aws-access-key", join("AKIA", "ABCDEFGHIJKLMNOP")],
  ["github-token", join("ghp", "_", "a".repeat(36))],
  ["provider-key", join("sk", "-ant-", "b".repeat(30))],
  ["slack-token", join("xox", "b-", "1234567890-abcdef")],
  ["bearer-token", join("Bearer ", "c".repeat(32))],
  [
    "jwt",
    join("eyJ", "d".repeat(10), ".eyJ", "e".repeat(10), ".", "f".repeat(10)),
  ],
  [
    "url-password",
    join("https://user", ":", "hunter2secret", "@example.com/path"),
  ],
];

test.each(samples)("masks %s", (kind, secret) => {
  const result = redactSecrets(`before ${secret} after`);
  expect(result.masked).toBe(1);
  expect(result.text).toContain(`[masked:${kind}]`);
  expect(result.text.startsWith("before ")).toBe(true);
  expect(result.text).not.toContain(secret.slice(8, 24));
  expect(holdsSecret(secret)).toBe(true);
});

test("ordinary text, hashes and version numbers are left alone", () => {
  const text =
    "commit a214bc9aa1eb771f495dbfbaa4b65369ace88771, sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08, @scope/token-providers 3.1127.0, https://example.com/a:b";
  expect(redactSecrets(text)).toEqual({ text, masked: 0 });
  expect(holdsSecret(text)).toBe(false);
});

test("counts every secret and applies extra patterns; a broken extra pattern is ignored", () => {
  const two = `${samples[1]?.[1]} and ${samples[2]?.[1]} and internal-42`;
  expect(redactSecrets(two).masked).toBe(2);
  const withExtra = redactSecrets(two, ["internal-\\d+", "(broken"]);
  expect(withExtra.masked).toBe(3);
  expect(withExtra.text).toContain("[masked:custom]");
});

test("an unterminated private key block is masked to the end", () => {
  const cut = join("x -----BEGIN PRIV", "ATE KEY-----\nMIIE");
  expect(redactSecrets(cut)).toEqual({
    text: "x [masked:private-key]",
    masked: 1,
  });
});

test("the value of a variable with a telling name is hidden, tool results keep it", () => {
  const line = "DB_PASSWORD=hunter2 PORT=80 npm start";
  expect(maskEnvironment(line)).toBe("DB_PASSWORD=[masked:environment] PORT=80 npm start");
  expect(redactSecrets(line).masked).toBe(0);
});

test("text only an advisor reads loses shorter keys too", () => {
  for (const key of [join("sk", "-abcdefgh12"), join("gh", "p_", "a".repeat(24)), join("github", "_pat_", "a".repeat(22)), join("AI", "za", "b".repeat(31))]) {
    expect(holdsSecret(key)).toBe(false);
    expect(maskShortKeys(`key ${key} here`)).toBe("key [masked:key] here");
  }
  expect(maskShortKeys("risk-assessment sk-learn")).toBe("risk-assessment sk-learn");
});
