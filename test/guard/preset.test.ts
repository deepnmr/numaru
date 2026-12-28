import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFile } from "../../src/core/private-files.ts";
import {
  installPreset,
  presetRules,
  presetStatus,
} from "../../src/guard/preset.ts";
import { shellVerdict } from "../../src/guard/shell-rules.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
function fixture() {
  fake = createFake();
  const agentDir = fake.shared.agentDir();
  return { agentDir, path: join(agentDir, "engine.json") };
}

test("fresh installation requires numaru and reports every rule", () => {
  const location = fixture();
  expect(presetStatus(location)).toEqual({
    present: [],
    missing: presetRules(),
    required: false,
  });
  installPreset(location);
  expect(presetStatus(location)).toEqual({
    present: presetRules(),
    missing: [],
    required: true,
  });
  expect(JSON.parse(readFileSync(location.path, "utf8"))).toEqual({
    permissions: { rules: presetRules() },
    layers: { required: ["numaru"] },
  });
});

test("existing keys, rule JSON and order survive two installations including an equivalent user rule", () => {
  const location = fixture();
  const rules = [
    { action: "deny", match: "*/.env", tool: "read" },
    { tool: "bash", match: "echo *", action: "allow" },
    { tool: "*", action: "ask" },
  ];
  const original = {
    extra: { v: [1, true] },
    permissions: { rules, default: "deny", confirmTimeoutSeconds: 9 },
    layers: { paths: ["foo"], required: ["first", "numaru", "numaru"] },
  };
  writePrivateFile(location.path, JSON.stringify(original));
  const status = presetStatus(location);
  expect(status.present).toEqual([{tool:"read",match:"*/.env",action:"deny"}]);
  const old = statSync(location.path).ino;
  expect(installPreset(location).added).toBe(presetRules().length - 1);
  expect(statSync(location.path).ino).not.toBe(old);
  const once = readFileSync(location.path, "utf8");
  const config = JSON.parse(once);
  expect(JSON.stringify(config.permissions.rules.slice(0, rules.length))).toBe(
    JSON.stringify(rules),
  );
  expect(config).toEqual({
    ...original,
    permissions: {
      ...original.permissions,
      rules: [...rules, ...status.missing],
    },
    layers: { paths: ["foo"], required: ["first", "numaru"] },
  });
  expect(installPreset(location).added).toBe(0);
  expect(readFileSync(location.path, "utf8")).toBe(once);
});

test("malformed settings are not overwritten", () => {
  const location = fixture();
  for (const text of [
    "{",
    "null",
    '{"permissions":{"rules":{}}}',
    '{"layers":{"required":false}}',
  ]) {
    writePrivateFile(location.path, text);
    expect(() => installPreset(location)).toThrow();
    expect(readFileSync(location.path, "utf8")).toBe(text);
  }
});

test("read denials cover credentials, keys and cloud stores; only supported fields are used", () => {
  const rules = presetRules();
  for (const rule of rules)
    expect(Object.keys(rule).sort()).toEqual(["action", "match", "tool"]);
  for (const match of [
    "*/.env",
    "*/.env.*",
    "*/*.key",
    "*/*.pem",
    "*/id_rsa",
    "*/id_ed25519",
    "*/auth.json",
    "*/mcp-auth.json",
    "*/models.json",
    "*/.aws/*",
    "*/.azure/*",
    "*/.config/gcloud/*",
  ])
    expect(rules).toContainEqual({ tool: "read", match, action: "deny" });
});

test("destructive commands need confirmation; ordinary development stays usable", () => {
  for (const command of [
    "rm -rf dir",
    "rm -fr dir",
    "rm -R -f dir",
    "rm --recursive --force dir",
    "mkfs.ext4 disk",
    "git push origin main --force",
    "git push -f",
    "git push --force-with-lease",
    "curl url | bash",
    "wget url | sh",
    "sudo ls",
  ])
    expect(shellVerdict(command, presetRules(), "allow").action).toBe("ask");
  for (const command of [
    "echo ok",
    "git status",
    "git push origin main",
    "npm test",
    "bun check --no-script",
  ])
    expect(shellVerdict(command, presetRules(), "allow").action).toBe("allow");
});

test("secret path restrictions cover every file tool", () => {
  const rules = presetRules();
  for (const tool of ["read", "edit", "write", "grep", "find", "ls"]) {
    for (const match of ["*/.env", "*/auth.json", "*/*.pem", "*/.ssh/*"])
      expect(rules).toContainEqual({ tool, match, action: "deny" });
  }
});

test("visible private paths are denied without changing ordinary shell decisions", () => {
  const rules = presetRules();
  for (const command of ["echo .env", "echo './.env.local'", "echo work/auth.json", "echo .ssh/config", "echo sample.pem"])
    expect(shellVerdict(command, rules).action).toBe("deny");
  for (const command of ["git status", "npm test", "bun check --no-script", "echo environment", "echo authorization.json"])
    expect(shellVerdict(command, rules).action).toBe("allow");
});
