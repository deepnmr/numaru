import { createServer } from "node:http";
import { once } from "node:events";
import { check } from "../lib.mjs";

export default async (world) => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.end("private content");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port = server.address().port;
    world.script([
      {
        match: "^fetch (.*)$",
        toolCalls: [{ name: "web_fetch", arguments: { url: "$1" } }],
      },
    ]);
    for (const host of ["127.0.0.1", "localhost", "2130706433"]) {
      const run = await world.ask(`fetch http://${host}:${port}/`);
      check(run.code === 0, run.stderr);
      check(
        /refused: non-public/.test(run.answer),
        `missing refusal: ${run.answer}`,
      );
    }
    check(requests === 0, `private server received ${requests} requests`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};
