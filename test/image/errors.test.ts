import { expect, test } from "bun:test";
import { fixture } from "./support.ts";
import { createFake } from "../support/fake-api.ts";
import { image } from "../../src/image/index.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { join } from "node:path";

test("missing provider explains sync and HTTP errors and non PNG stay error results", async () => {
  const fake = createFake(image);
  try {
    const result = await fake.call("image_generate", { prompt: "x" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("nmr models sync");
  } finally {
    fake.dispose();
  }
  for (const response of [
    { status: 503, body: { error: "unavailable" } },
    { body: { model: "x", data: [{ b64_json: "bm90IHBuZw==" }] } },
  ]) {
    const f = await fixture(() => response);
    try {
      expect(
        (await f.fake.call("image_generate", { prompt: "x" })).isError,
      ).toBe(true);
    } finally {
      await f.close();
    }
  }
});
test("slow endpoint is bounded by image timeout", async () => {
  const gate = Promise.withResolvers<{ body: unknown }>();
  const f = await fixture(() => gate.promise);
  try {
    f.fake.setSettings("image", { timeoutSeconds: 0.01 });
    expect((await f.fake.call("image_generate", { prompt: "x" })).isError).toBe(
      true,
    );
  } finally {
    gate.resolve({ body: {} });
    await f.close();
  }
});

test("missing image model and unreachable provider explain the failure", async () => {
  const f = await fixture();
  try {
    f.fake.setSettings("image", { model: "absent" });
    const missing = await f.fake.call("image_generate", { prompt: "x" });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing)).toContain("nmr models sync");
    f.fake.setSettings("image", { model: "" });
    writePrivateFile(
      join(f.fake.shared.agentDir(), "models.json"),
      JSON.stringify({
        providers: {
          opencodex: {
            baseUrl: "http://127.0.0.1:1/v1",
            apiKey: "placeholder",
            models: [{ id: "test-image" }],
          },
        },
      }),
    );
    expect((await f.fake.call("image_generate", { prompt: "x" })).isError).toBe(
      true,
    );
    expect(f.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
});
