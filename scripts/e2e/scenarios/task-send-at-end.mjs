// A message sent to a helper in the moment it ends is either delivered or told as not sent, never reported as sent
// and then lost (corvus7 1-B 8). A level 2 layer drives numaru's delegate service from inside the session: it starts a
// helper, sends to it around the moment it ends (learnt from runs that got nothing), and records what send answered. The
// scripted model logs every request, so a message that reached the helper is seen there.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

const probe = `export default function setup(api) {
  const numaru = api.use("numaru");
  const turn = () => new Promise((done) => setImmediate(done));
  api.registerTool({
    name: "send_race",
    description: "Sends to helpers in the moment they end.",
    parameters: { type: "object", properties: { offsets: { type: "array", items: { type: "number" } } }, required: ["offsets"], additionalProperties: false },
    async execute(params) {
      const delegate = numaru.delegate;
      const results = [];
      // How long a helper runs when nobody sends to it, learnt from the runs that got nothing.
      let length;
      for (const [index, offset] of [undefined, ...params.offsets].entries()) {
        const id = delegate.start({ prompt: "child " + index, title: "c" + index });
        while (delegate.status(id)?.state === "queued") await turn();
        const begun = performance.now();
        const wait = length === undefined || offset === undefined ? Infinity : length + offset;
        while (performance.now() - begun < wait && delegate.status(id)?.state === "running") await turn();
        const before = delegate.status(id)?.state;
        const sent = wait === Infinity ? false : delegate.send(id, "LATE " + index);
        while (["queued", "running"].includes(delegate.status(id)?.state)) await turn();
        if (!sent) length = length === undefined ? performance.now() - begun : (length * 3 + performance.now() - begun) / 4;
        if (offset !== undefined) results.push({ index, offset, wait, before, sent, after: delegate.status(id)?.state });
      }
      return { content: [{ type: "text", text: JSON.stringify(results) }], details: results };
    },
  });
}
`;

export default async function sendAtEnd(world) {
  const dir = join(world.root, "send-probe");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "layer.json"), JSON.stringify({ name: "send-probe", version: "0.1.0", level: 2, engine: "^1.4.0", requires: { numaru: ">=0.1.0" }, main: "index.mjs" }));
  writeFileSync(join(dir, "index.mjs"), probe);
  writeFileSync(join(world.work, "a.txt"), "a\n");
  // Offsets around the end of a run, a twentieth of a millisecond apart.
  const offsets = Array.from({ length: 200 }, (_, at) => -6 + at * 0.05);
  world.script([
    { match: "^child \\d+$", toolCalls: [{ name: "read", arguments: { path: "a.txt" } }] },
    { match: "^LATE \\d+$", text: "late seen" },
    { match: "^race$", toolCalls: [{ name: "send_race", arguments: { offsets } }] },
    { onTool: "^read$", text: "child done" },
    { onTool: "^send_race$", text: "$RESULT" },
    { text: "ok" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  const run = await world.ask("race", { args: ["--layer", dir, "--trust-layer", "--"], timeoutMs: 600_000 });
  check(run.code === 0, run.stderr.slice(-2000));
  const call = run.events.find((event) => event.type === "tool_execution_end" && event.toolName === "send_race");
  check(call && !call.isError, `${JSON.stringify(call ?? null).slice(0, 2000)} ${run.answer.slice(0, 1000)} ${run.stderr.slice(-1500)}`);
  const results = call.result.details;
  const seen = new Set(world.modelLog().filter((record) => record.kind === "request").map((record) => record.lastText));
  const rows = results.map((row) => ({ ...row, delivered: seen.has(`LATE ${row.index}`) }));
  const lost = rows.filter((row) => row.sent && !row.delivered);
  const counts = { tries: rows.length, sent: rows.filter((row) => row.sent).length, delivered: rows.filter((row) => row.delivered).length, lost: lost.length };
  console.log(`send at end: ${JSON.stringify(counts)}${lost.length > 0 ? ` lost: ${JSON.stringify(lost.slice(0, 5))}` : ""}`);
  check(rows.some((row) => row.sent && row.delivered) && rows.some((row) => !row.sent), `the sweep crosses the end of the helper: ${JSON.stringify(counts)}`);
  check(lost.length === 0, `${lost.length} message(s) were reported as sent and never reached the helper: ${JSON.stringify(lost.slice(0, 5))}`);
}
