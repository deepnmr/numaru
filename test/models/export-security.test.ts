import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncOpencodex } from "../../src/models/sync.ts";

const directories: string[] = [];
const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/opencodex-pi-real.json", import.meta.url),
    "utf8",
  ),
);
afterEach(() => {
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
async function sync(change: (provider: Record<string, unknown>) => void) {
  const agentDir = mkdtempSync(join(tmpdir(), "numaru-export-boundary-"));
  directories.push(agentDir);
  const document = structuredClone(fixture);
  change(document.providers.opencodex);
  return syncOpencodex({
    agentDir,
    run: async () => ({ code: 0, stdout: JSON.stringify(document) }),
  });
}

test("approved HTTPS proxy origins retain actual export compatibility", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "numaru-approved-export-"));
  directories.push(agentDir);
  const document = structuredClone(fixture);
  document.providers.opencodex.baseUrl = "https://models.example.invalid/v1";
  document.providers.opencodex.apiKey = "OPENCODEX_API_KEY";
  expect(
    (
      await syncOpencodex({
        agentDir,
        approvedHosts: ["https://models.example.invalid"],
        run: async () => ({ code: 0, stdout: JSON.stringify(document) }),
      })
    ).status,
  ).toBe("synced");
});

test("export header values must be literal at provider and model boundaries", async () => {
  // src/models/sync.ts:24 checked only provider string types; model headers were unchecked.
  for (const value of [
    "!invalid-reference",
    "${OPENCODEX_API_KEY}",
    "OPENCODEX_API_KEY",
  ])
    for (const model of [false, true])
      expect(
        (
          await sync((provider) => {
            if (model)
              (provider.models as Record<string, unknown>[])[0]!.headers = {
                "x-client": value,
              };
            else provider.headers = { "x-client": value };
          })
        ).status,
      ).toBe("failed");
});

test("export credentials are dedicated and remote endpoints require approval", async () => {
  // src/models/sync.ts:33 accepted every uppercase credential name at any host.
  expect(
    (
      await sync((provider) => {
        provider.apiKey = "UNRELATED_CREDENTIAL";
      })
    ).status,
  ).toBe("failed");
  expect(
    (
      await sync((provider) => {
        provider.apiKey = "OPENCODEX_API_KEY";
        provider.baseUrl = "https://models.example.invalid/v1";
      })
    ).status,
  ).toBe("failed");
});

test("export refuses unknown provider and model overrides and remote plaintext", async () => {
  for (const model of [false, true])
    expect(
      (
        await sync((provider) => {
          const target = model
            ? (provider.models as Record<string, unknown>[])[0]!
            : provider;
          target.unrecognizedOverride = true;
        })
      ).status,
    ).toBe("failed");
  expect(
    (
      await sync((provider) => {
        provider.baseUrl = "http://models.example.invalid/v1";
      })
    ).status,
  ).toBe("failed");
});
