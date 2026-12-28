import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { createClient, type ResponseData } from "../../src/web/client.ts";
import { createWeb } from "../../src/web/index.ts";
import { createFake } from "../support/fake-api.ts";

export function fixture(body: string, type = "text/html", status = 200) {
  return createFake(
    createWeb(
      createClient({
        resolver: async () => [{ address: "8.8.8.8", family: 4 }],
        connector: async () => ({ body, type, status }),
      }),
    ),
  );
}
export function responses(reply: (url: URL) => ResponseData) {
  return createClient({
    resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    connector: async (checked) => reply(checked.url),
  });
}
export async function local(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("no server");
  return {
    server,
    url: `http://public.test:${address.port}/`,
    client: createClient({
      resolver: async () => [{ address: "127.0.0.1", family: 4 }],
      allowTestAddress: (ip) => ip === "127.0.0.1",
    }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
        server.closeAllConnections();
      }),
  };
}
