// The hint about AGENTS.md in a real terminal: said once in a project without them, not again, never without a screen.
// Then two skills: /init-deep hands its procedure over, and reading git-master brings the rule about the commit footer.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, repoRoot, scriptLayer } from "../lib.mjs";

export default async function scenario(world) {
  const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: world.work, stdio: "pipe" });
  git("init", "-q", "-b", "trunk");
  mkdirSync(join(world.work, "src"));
  for (let i = 0; i < 8; i++) writeFileSync(join(world.work, "src", `f${i}.ts`), "export {};\n");
  git("add", ".");
  git("commit", "-qm", "first");
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.script([
    { match: "^open the skill", times: 1, toolCalls: [{ name: "read", arguments: { path: join(repoRoot, "skills", "git-master", "SKILL.md") } }] },
    { onTool: "read", text: "rule received" },
    { match: "AGENTS.md for a whole repository", text: "procedure received" },
  ]);
  const silent = await world.ask("hello");
  equal(silent.code, 0, silent.stderr);
  check(!`${silent.stdout}${silent.stderr}`.includes("/init-deep writes them"), "nothing is said without a screen");

  const out = join(world.root, "shown");
  const script = join(repoRoot, "skills", "visual-qa", "scripts", "terminal.mjs");
  const program = [world.nmrPath, "--layer", scriptLayer, "--trust-layer", "--approve", "--offline", "--model", "script/main"];
  const play = async (...steps) => {
    const run = await exec("node", [script, "--out", out, "--cols", "160", "--rows", "50", ...steps, "--", ...program], { cwd: world.work, env: world.env(), timeoutMs: 180_000 });
    const text = readFileSync(join(out, "terminal.txt"), "utf8");
    equal(run.code, 0, `${run.stderr.slice(-300)}\n${text}`);
    return { all: readFileSync(join(out, "terminal.ansi"), "utf8"), text };
  };
  const first = await play("--wait", "AGENTS.md tells agents", "--input", "/init-deep{Enter}", "--wait", "procedure received", "--input", "open the skill{Enter}", "--wait", "rule received");
  check(first.all.includes("1 of 1"), "with the reason");
  check(first.text.includes("rule received"), `the last screen is kept as text: ${first.text}`);
  const second = await play("--wait", "(auto)", "--input", "/init-deep-advisor{Enter}", "--wait", "hint is on");
  check(!second.all.includes("AGENTS.md tells agents"), "and not at the next start");
  const log = JSON.stringify(world.modelLog());
  check(log.includes("numaru-commit-footer"), "the rule about the footer came with the skill");
}
