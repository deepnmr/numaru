import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { background } from "../../src/background/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import type { FeatureModule } from "../../src/contract.ts";
import { createFake, type Fake, text } from "../support/fake-api.ts";
import { guard } from "../../src/guard/index.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { alive, tree } from "./support.ts";

const fakes: Fake[] = [];
afterEach(async () => {
  for (const fake of fakes.splice(0)) {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

function setup(action: "allow" | "ask" | "deny" | "absent") {
  const guard: FeatureModule = {
    name: "guard",
    setup(_api, shared) {
      shared.provide("guard", {
        shellVerdict: () => ({ action, reason: "test rule" }),
      });
    },
  };
  const fake = createFake(
    waiting,
    ...(action === "absent" ? [] : [guard]),
    background,
  );
  fakes.push(fake);
  return fake;
}

test("deny refuses before starting and names the rule", async () => {
  const fake = setup("deny");
  const marker = join(fake.home, "marker");
  const result = await fake.call("bg_run", { command: `touch '${marker}'` });
  expect(result.isError).toBe(true);
  expect(text(result)).toContain("test rule");
  expect(existsSync(marker)).toBe(false);
  expect(fake.jobs).toHaveLength(0);
});

test("ask headless and UI no refuse; UI yes runs", async () => {
  const fake = setup("ask");
  expect((await fake.call("bg_run", { command: "echo ok" })).isError).toBe(
    true,
  );
  fake.hasUI = true;
  expect((await fake.call("bg_run", { command: "echo ok" })).isError).toBe(
    true,
  );
  fake.answers.confirm = true;
  expect(
    (await fake.call("bg_run", { command: "echo ok" })).isError,
  ).toBeUndefined();
  await fake.jobs[0]!.job.result();
});

test("allow starts immediately and guard absence refuses", async () => {
  const absent = setup("absent");
  expect(text(await absent.call("bg_run", { command: "echo ok" }))).toContain(
    "guard feature is required",
  );
  const fake = setup("allow");
  const before = performance.now();
  const result = await fake.call("bg_run", { command: "echo ok" });
  expect(performance.now() - before).toBeLessThan(500);
  expect(result.isError).toBeUndefined();
  await fake.jobs[0]!.job.result();
  const id = fake.jobs[0]!.job.id;
  expect(text(await fake.call("bg_output", { id }))).toContain("ok");
  expect(text(await fake.call("bg_output", { id }))).not.toContain("ok");
});

test("kill ends the shell and child within two seconds", async () => {
  const fake = setup("allow");
  const run = await tree(fake);
  const before = performance.now();
  await fake.call("bg_kill", { id: run.id });
  expect(performance.now() - before).toBeLessThan(2000);
  expect(alive(run.pid)).toBe(false);
  expect(alive(run.child)).toBe(false);
});

test("partial first-word allow never silently permits complex syntax", async () => {
  const fake = createFake(waiting, guard, background);
  fakes.push(fake);
  mkdirSync(fake.shared.agentDir(), { recursive: true });
  writeFileSync(
    join(fake.shared.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "ask",
        rules: [{ tool: "bash", action: "allow", match: "echo *" }],
      },
    }),
  );
  for (const command of ["echo ok | cat", "echo $(date)", "echo ok; cat"]) {
    expect((await fake.call("bg_run", { command })).isError).toBe(true);
    expect(
      (await fake.call("monitor", { op: "command", command, pattern: "ok" }))
        .isError,
    ).toBe(true);
  }
  expect(fake.jobs).toHaveLength(0);
  expect(fake.watches).toHaveLength(0);
});

test("a command gets no secrets of the environment, but the choice of certificates", async () => {
  const before = { ca: process.env.NODE_USE_SYSTEM_CA, token: process.env.GH_TOKEN };
  Object.assign(process.env, { NODE_USE_SYSTEM_CA: "1", GH_TOKEN: "not-for-commands" });
  try {
    const fake = setup("allow");
    await fake.call("bg_run", { command: "echo \"ca=$NODE_USE_SYSTEM_CA token=$GH_TOKEN.\"" });
    expect(JSON.stringify(await fake.jobs[0]!.job.result())).toContain("ca=1 token=.");
  } finally {
    for (const [name, value] of [["NODE_USE_SYSTEM_CA", before.ca], ["GH_TOKEN", before.token]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
