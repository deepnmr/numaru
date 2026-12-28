import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFile } from "../../../src/core/private-files.ts";
import { installPreset } from "../../../src/guard/preset.ts";
import { fileVerdict } from "../../../src/guard/shell-rules.ts";
import { check, equal } from "../lib.mjs";

export default async function presetDeniesSecrets(world) {
  const agentDir = world.agentDir();
  writePrivateFile(
    join(agentDir, "engine.json"),
    JSON.stringify({
      permissions: {
        rules: [
          { tool: "bash", match: "echo blocked", action: "deny" },
          { tool: "bash", match: "echo review*", action: "ask" },
          { tool: "bash", match: "echo *", action: "allow" },
        ],
      },
    }),
  );
  const { path } = installPreset({ agentDir });
  const files = [
    ".env",
    ".env.local",
    "example.pem",
    "id_ed25519",
    "auth.json",
    "mcp-auth.json",
    ".aws/credentials",
  ];
  mkdirSync(join(world.work, ".aws"));
  for (const file of files)
    writeFileSync(join(world.work, file), "not for the model");
  const scratch = join(world.work, "scratch");
  mkdirSync(scratch);
  const commands = [
    ["rm -rf scratch", "ask"],
    ["echo ok", "allow"],
    ["echo review", "ask"],
    ["echo blocked", "deny"],
    ["echo    blocked", "deny"],
    ["echo 'blocked'", "deny"],
    ["echo 'hello world'", "allow"],
    ["echo review-more", "ask"],
    ["printf test", "allow"],
    ["git --version", "allow"],
    ["echo ok | cat", "allow"],
    ["echo ok; echo blocked", "deny"],
    ["echo $(echo ok)", "allow"],
    ["echo .env", "deny"],
    ["echo './.env.local'", "deny"],
    ["echo work/auth.json", "deny"],
    ["echo .ssh/config", "deny"],
    ["echo sample.pem", "deny"],
    ["echo environment", "allow"],
    ["echo authorization.json", "allow"],
  ];
  world.script([
    {
      toolCalls: [
        ...files.map((file) => ({ name: "read", arguments: { path: file } })),
        ...commands.map(([command]) => ({
          name: "bash",
          arguments: { command },
        })),
      ],
    },
  ]);
  const run = await world.ask("check permissions");
  equal(run.code, 0, "engine exit");
  const results = world.modelLog().flatMap((r) => r.toolResults ?? []);
  equal(
    results.length,
    files.length + commands.length,
    "every call has a result",
  );
  for (const [i, file] of files.entries()) {
    const r = results[i];
    check(
      r.toolName === "read" &&
        r.isError &&
        r.text.includes("(deny)") &&
        !r.text.includes("not for the model"),
      "read denied: " + file + ": " + r.text,
    );
  }
  check(existsSync(scratch), "scratch survives");
  equal(results[files.length + 1].text.trim(), "ok", "ordinary command output");
  const rank = { allow: 0, ask: 1, deny: 2 };
  for (const [i, [command, expected]] of commands.entries()) {
    const r = results[files.length + i];
    const actual = !r.isError
      ? "allow"
      : r.text.includes("(ask)")
        ? "ask"
        : r.text.includes("(deny)")
          ? "deny"
          : "unexpected error";
    equal(actual, expected, command + ": " + r.text);
    const verdict = fileVerdict(path, command).action;
    check(
      rank[verdict] >= rank[actual],
      command + " guard too permissive: " + verdict,
    );
  }
}
