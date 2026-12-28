import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executable } from "../../src/codetools/client.ts";
import { text } from "../support/fake-api.ts";
import { dispose, fixture, pids } from "./support.ts";

test("workspace binaries require explicit trust while trusted roots retain local servers", () => {
  // src/codetools/client.ts:14 preferred node_modules/.bin without a trust decision.
  const fake = fixture();
  const old = process.env.PATH;
  try {
    const bin = join(fake.home, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    const local = join(bin, "numaru-fixture-server");
    writeFileSync(local, "fixture");
    chmodSync(local, 0o700);
    process.env.PATH = "";
    expect(executable("numaru-fixture-server", fake.home)).toBeUndefined();
    expect(executable("numaru-fixture-server", fake.home, true)).toBe(local);
  } finally {
    process.env.PATH = old;
    fake.dispose();
  }
});

test("ast search uses a private config outside the workspace", async () => {
  // src/codetools/index.ts:345 inherited workspace sgconfig discovery through cwd.
  const fake = fixture();
  const old = process.env.PATH;
  try {
    const bin = join(fake.home, "bin");
    mkdirSync(bin);
    const probe = join(bin, "ast-grep");
    writeFileSync(
      probe,
      `#!${process.execPath}\nconst args = process.argv.slice(2); const at = args.indexOf('--config'); console.error(JSON.stringify({cwd:process.cwd(),config:args[at+1],at})); process.exit(2);\n`,
    );
    chmodSync(probe, 0o700);
    process.env.PATH = bin;
    const result = await fake.call("code_search", {
      path: "main.ts",
      pattern: "first()",
      lang: "typescript",
    });
    const evidence = JSON.parse(text(result).slice("ast-grep failed: ".length));
    expect(evidence.at).toBeGreaterThanOrEqual(0);
    expect(evidence.cwd).not.toBe(fake.home);
    expect(evidence.config.startsWith(fake.home + "/")).toBe(false);
    expect(readFileSync(evidence.config, "utf8")).toContain("ruleDirs");
  } finally {
    process.env.PATH = old;
    await dispose(fake);
  }
});

test("headless untrusted workspaces do not start language servers", async () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [] });
  try {
    const result = await fake.call("code_diagnostics", { path: "main.ts" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("trust");
    expect(pids(fake)).toHaveLength(0);
  } finally {
    await dispose(fake);
  }
});
