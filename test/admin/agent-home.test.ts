import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentHome, main } from "../../src/admin/cli.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "numaru-agent-home-"));
});
afterEach(() => {
  delete process.env.MITDOL_CODING_AGENT_DIR;
  rmSync(dir, { recursive: true, force: true });
});

test("commands outside a session use the agent folder the session would use", () => {
  const root = join(dir, ".numaru");
  expect(agentHome(root, {})).toEqual({ agentDir: join(root, "agent"), configRoot: root });
  expect(agentHome(root, { MITDOL_CODING_AGENT_DIR: join(dir, "iso") })).toEqual({ agentDir: join(dir, "iso"), configRoot: join(dir, "iso") });
  expect(agentHome(root, { MITDOL_CODING_AGENT_DIR: join(dir, "other", ".numaru", "agent") })).toEqual({ agentDir: join(dir, "other", ".numaru", "agent"), configRoot: join(dir, "other", ".numaru") });
  expect(agentHome(root, { MITDOL_CODING_AGENT_DIR: "~/iso" }).agentDir).toBe(join(homedir(), "iso"));
});

test("nmr models default writes into the moved agent folder", async () => {
  const root = join(dir, ".numaru");
  const moved = join(dir, "iso");
  mkdirSync(moved, { recursive: true });
  process.env.MITDOL_CODING_AGENT_DIR = moved;
  await main(["models", "default", "fake/model"], root);
  expect(JSON.parse(readFileSync(join(moved, "settings.json"), "utf8"))).toMatchObject({ defaultProvider: "fake", defaultModel: "model" });
  expect(existsSync(join(root, "agent", "settings.json"))).toBe(false);
});

test("the launcher checks the models of the moved agent folder", () => {
  const template = readFileSync(fileURLToPath(new URL("../../bin/nmr", import.meta.url)), "utf8");
  const calls = join(dir, "calls");
  const node = join(dir, "node");
  writeFileSync(node, `#!/bin/sh\necho "$@" >> '${calls}'\n`);
  chmodSync(node, 0o755);
  mkdirSync(join(dir, "libexec"));
  writeFileSync(join(dir, "libexec", "nmr"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "libexec", "nmr"), 0o755);
  const launcher = join(dir, "nmr");
  writeFileSync(launcher, template.replace("@NODE@", `'${node}'`).replace("@ROOT@", `'${dir}'`).replace("@ENTRY@", "'entry'"));
  chmodSync(launcher, 0o755);
  const fresh = (agent: string) => {
    mkdirSync(join(agent, "layer-data", "numaru"), { recursive: true });
    writeFileSync(join(agent, "layer-data", "numaru", "settings.json"), "{}");
    for (const name of ["models.json", ".models-sync.json"]) writeFileSync(join(agent, name), "{}");
    writeFileSync(join(agent, ".models-sync-next"), `${Math.floor(Date.now() / 1000) + 3600}\n`);
  };
  const run = (env: Record<string, string>) => {
    rmSync(calls, { force: true });
    spawnSync(launcher, ["-p", "hi"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: dir, ...env } });
    return existsSync(calls) ? readFileSync(calls, "utf8").trim() : "";
  };
  fresh(join(dir, "agent"));
  expect(run({})).toBe("");
  const moved = join(dir, "iso");
  expect(run({ MITDOL_CODING_AGENT_DIR: moved })).toBe("entry models sync --auto");
  fresh(moved);
  rmSync(join(dir, "agent"), { recursive: true });
  expect(run({ MITDOL_CODING_AGENT_DIR: moved })).toBe("");
  expect(run({ MITDOL_CODING_AGENT_DIR: "~/iso" })).toBe("");
});
