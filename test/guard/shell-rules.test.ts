import { expect, test } from "bun:test";
import { join } from "node:path";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { guard } from "../../src/guard/index.ts";
import { shellVerdict, type Rule } from "../../src/guard/shell-rules.ts";
import type { GuardService } from "../../src/services.ts";
import { createFake } from "../support/fake-api.ts";

const allow: Rule = { tool: "bash", action: "allow", match: "?*" };
const defaults: Rule = { tool: "bash", action: "deny" };
const cases: [string, Rule["action"]][] = [
  ["echo ok", "allow"],
  [" echo   ok ", "allow"],
  ["echo -n a/b+c@d.%_-,=e", "allow"],
  ['echo "hello world"', "allow"],
  ["echo 'hello world'", "allow"],
  ["echo '$(date)'", "allow"],
  ["echo '$HOME'", "allow"],
  ["echo '`date`'", "allow"],
  ["echo 'x;y|z'", "allow"],
  ['echo "x && y"', "allow"],
  ["echo '*'", "allow"],
  ["echo ''", "allow"],
  ["git   status", "allow"],
  ["npm test", "allow"],
  ["echo \\x", "ask"],
  ["echo \\;", "ask"],
  ['echo "a\\b"', "ask"],
  ['echo "$(date)"', "ask"],
  ['echo "$HOME"', "ask"],
  ["echo $1", "ask"],
  ["echo $HOME", "ask"],
  ["echo `date`", "ask"],
  ["echo $(date)", "ask"],
  ["echo <(date)", "ask"],
  ["echo >(cat)", "ask"],
  ["echo foo; echo bar", "ask"],
  ["echo a && echo b", "ask"],
  ["echo a || echo b", "ask"],
  ["echo a &", "ask"],
  ["echo a | echo b", "ask"],
  ["echo a |& cat", "ask"],
  ["echo a >out", "ask"],
  ["echo a >>out", "ask"],
  ["echo a 2>&1", "ask"],
  ["echo a >/dev/null", "ask"],
  ["echo a &>/dev/null", "ask"],
  ["echo <in", "ask"],
  ["echo <<EOF\nvalue\nEOF", "ask"],
  ["echo <<<word", "ask"],
  ["(echo a)", "ask"],
  ["echo (a)", "ask"],
  ["echo {a,b}", "ask"],
  ["echo *", "ask"],
  ["echo ??", "ask"],
  ["echo a[1]", "ask"],
  ["echo # text", "ask"],
  ["echo !", "ask"],
  ["echo ~", "ask"],
  ["echo \nnext", "ask"],
  ['echo "a\nb"', "ask"],
  ["echo a\n", "ask"],
  ['echo "unfinished', "ask"],
  ["echo 'unfinished", "ask"],
  ["echo \\", "ask"],
  ["echo a\\\nb", "ask"],
  ["VAR=x echo text", "ask"],
  ["/bin/echo ok", "ask"],
  ["sudo echo ok", "ask"],
  ["eval echo ok", "ask"],
  ["sh -c date", "ask"],
  ["env echo hi", "ask"],
  ["bash -c echo", "ask"],
  ["find .", "ask"],
  ["ssh remote", "ask"],
  ["time echo ok", "ask"],
  ["echo \u00a0x", "ask"],
  ["", "ask"],
  ["  ", "ask"],
  ["echo \u2028ok", "deny"],
  ["echo \u2029ok", "deny"],
  ["echo \u200bok", "deny"],
  ["echo \u0000", "deny"],
  ["echo \r", "deny"],
  ["echo \u001b", "deny"],
  ["echo \u2066", "deny"],
  ["echo " + "x".repeat(7996), "deny"],
  ["\n".repeat(80), "deny"],
];

for (const [command, expected] of cases) {
  test(expected + " for " + JSON.stringify(command).slice(0, 75), () => {
    expect(shellVerdict(command, [allow], "ask").action).toBe(expected);
  });
}

test("matched rules outrank tool defaults; the strictest match wins in either order", () => {
  const ask: Rule = { tool: "b?sh", match: "git *", action: "ask" };
  const deny: Rule = { tool: "*", match: "*--force*", action: "deny" };
  for (const rules of [
    [defaults, allow, ask, deny],
    [deny, ask, allow, defaults],
  ]) {
    expect(shellVerdict("echo ok", rules, "deny").action).toBe("allow");
    expect(shellVerdict("git push", rules, "deny").action).toBe("ask");
    expect(shellVerdict("git push --force", rules, "allow").action).toBe(
      "deny",
    );
    expect(shellVerdict("git push '--force'", rules, "allow").action).toBe(
      "deny",
    );
  }
});

test("tool defaults use longest literal spelling then strictness, else global default", () => {
  const rules: Rule[] = [
    { tool: "*", action: "deny" },
    { tool: "b*", action: "ask" },
    { tool: "bash", action: "allow" },
  ];
  expect(shellVerdict("echo hi", rules, "deny").action).toBe("allow");
  expect(shellVerdict("echo hi", [...rules, defaults], "allow").action).toBe(
    "deny",
  );
  expect(
    shellVerdict("echo hi", [{ tool: "read", action: "deny" }], "allow").action,
  ).toBe("allow");
  expect(shellVerdict("echo hi", [], "deny").action).toBe("deny");
});

test("unknown syntax cannot claim a narrow exception, or evade a possible denial", () => {
  const all = { ...allow, match: "*" };
  const command = "echo hi | cat";
  expect(shellVerdict(command, [], "allow").action).toBe("ask");
  expect(shellVerdict(command, [allow], "deny").action).toBe("deny");
  expect(shellVerdict(command, [all, defaults], "deny").action).toBe("allow");
  expect(
    shellVerdict(command, [all, { ...defaults, match: "cat" }], "allow").action,
  ).toBe("deny");
  expect(
    shellVerdict(
      "echo ok\nrm x",
      [all, { ...defaults, match: "*rm *" }],
      "allow",
    ).action,
  ).toBe("deny");
});

test("restrictions see normalized and unquoted forms; allow matches quoted spelling only", () => {
  const deny = { ...defaults, match: "echo no" };
  for (const input of ["echo  no", "echo 'no'", 'echo "no"', 'echo n"o"'])
    expect(shellVerdict(input, [allow, deny], "allow").action).toBe("deny");
  expect(
    shellVerdict("echo 'no'", [{ ...allow, match: "echo no" }], "deny").action,
  ).toBe("deny");
});

test("the live service notices changes and refuses invalid or missing settings with the path", () => {
  const fake = createFake(guard);
  try {
    const service = fake.shared.service<GuardService>("guard");
    const path = join(fake.shared.agentDir(), "engine.json");
    const call = () => service.shellVerdict("echo ok");
    expect(call().action).toBe("deny");
    expect(call().reason).toContain(path);
    writePrivateFile(path, "{}");
    expect(call().action).toBe("allow");
    writePrivateFile(
      path,
      JSON.stringify({ permissions: { rules: [defaults] } }),
    );
    expect(call().action).toBe("deny");
    for (const permissions of [
      false,
      { extra: true },
      { rules: 1 },
      { default: "other" },
      { rules: [{ ...allow, label: "preset" }] },
      { rules: [{ ...allow, match: "" }] },
    ]) {
      writePrivateFile(path, JSON.stringify({ permissions }));
      expect(call().action).toBe("deny");
      expect(call().reason).toContain(path);
    }
    writePrivateFile(path, "{");
    expect(call().action).toBe("deny");
    expect(call().reason).toContain(path);
  } finally {
    fake.dispose();
  }
});
