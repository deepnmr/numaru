import { check, equal } from "../lib.mjs";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rpc } from "../layers/level2/rpc.mjs";

export default async function scenario(world) {
  const client = await rpc(world);
  try {
    await client.turn("wake-ready");
    const state = await client.send("get_state");
    const id = state.sessionId;
    check(typeof id === "string", "RPC exposes session id");
    const settled = client.wait((event) => event.type === "agent_settled");
    const delivered = await world.nmr([
      "wake",
      id,
      "--source",
      "message",
      "--id",
      "outside-1",
      "--text",
      "outside-wake-marker",
    ]);
    equal(delivered.code, 0, "nmr wake accepted");
    check(delivered.stdout.includes("accepted"), "accepted receipt");
    await settled;
    const count = world
      .modelLog()
      .filter((entry) => entry.kind === "request").length;
    const duplicate = await world.nmr([
      "wake",
      id,
      "--source",
      "message",
      "--id",
      "outside-1",
      "--text",
      "outside-wake-marker",
    ]);
    equal(duplicate.code, 0, "duplicate acknowledged");
    check(duplicate.stdout.includes("duplicate"), "duplicate receipt");
    // A subsequent owner turn is a barrier for any turn the duplicate could queue.
    await client.turn("after-duplicate");
    equal(
      world.modelLog().filter((entry) => entry.kind === "request").length,
      count + 1,
      "duplicate causes no turn",
    );
    check(
      world
        .modelLog()
        .some(
          (entry) =>
            entry.kind === "request" &&
            entry.lastText.includes("outside-wake-marker"),
        ),
      "model receives outside text",
    );
  } finally {
    await client.close();
  }
  // Reproduce the documented crash window by retaining the delivering ticket
  // while removing only the final delivered ticket from the stopped test ledger.
  const ledgerDir = join(world.agentDir(), "ledger");
  const ledger = join(
    ledgerDir,
    readdirSync(ledgerDir).find((name) => name.endsWith(".jsonl")),
  );
  const lines = readFileSync(ledger, "utf8").trim().split("\n");
  writeFileSync(
    ledger,
    lines
      .filter((line) => {
        const record = JSON.parse(line);
        return !(
          record.op === "ticket" && record.ticket === "signal:message:outside-1"
        );
      })
      .join("\n") + "\n",
    { mode: 0o600 },
  );
  const resumed = await rpc(world, ["--session", world.sessionFiles()[0]]);
  try {
    const state = await resumed.send("get_state");
    const repeated = resumed.wait((event) => event.type === "agent_settled");
    equal(
      (
        await world.nmr([
          "wake",
          state.sessionId,
          "--source",
          "message",
          "--id",
          "outside-1",
          "--text",
          "replacement-must-not-appear",
        ])
      ).code,
      0,
      "recovery wake accepted",
    );
    await repeated;
    const messages = await resumed.send("get_messages");
    const recovered = messages.messages.findLast(
      (message) => message.details?.redelivered === true,
    );
    check(recovered, "engine marks delivery as repeated");
    check(
      recovered.details.redeliveryNote.startsWith(
        "This result may already have been delivered",
      ),
      "engine supplies first-line repeat warning",
    );
    check(
      recovered.details.redeliveryNote.includes(
        "do not repeat any outside action",
      ),
      "engine repeat warning forbids outside actions",
    );
    check(
      recovered.content.includes("outside-wake-marker") &&
        !recovered.content.includes("replacement-must-not-appear"),
      "engine reuses handler output without invoking it again",
    );
  } finally {
    await resumed.close();
  }
}
