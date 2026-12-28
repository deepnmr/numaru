import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { createFake } from "../support/fake-api.ts";
import { image } from "../../src/image/index.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";

export const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=";
export async function fixture(
  reply?: (
    body: Record<string, unknown>,
    req: IncomingMessage,
  ) =>
    | { status?: number; body: unknown }
    | Promise<{ status?: number; body: unknown }>,
) {
  const fake = createFake(image);
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text) as Record<string, unknown>;
    requests.push(body);
    const response = (await reply?.(body, req)) ?? {
      body: {
        model: "answered-image",
        data: Array.from({ length: Number(body.n) }, () => ({ b64_json: png })),
      },
    };
    res.writeHead(response.status ?? 200, {
      "content-type": "application/json",
    });
    res.end(JSON.stringify(response.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing address");
  writePrivateFile(
    join(fake.shared.agentDir(), "models.json"),
    JSON.stringify({
      providers: {
        opencodex: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "placeholder",
          models: [{ id: "test-image" }],
        },
      },
    }),
  );
  return {
    fake,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fake.dispose();
    },
  };
}
