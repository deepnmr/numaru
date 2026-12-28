import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { fakeOcx, install, mode, privateWrite } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  fakeOcx(world);
  const file = join(world.agentDir(), "models.json");
  privateWrite(file, JSON.stringify({ providers: { custom: { models: [] } } }));
  check((await world.nmr(["models", "sync"])).code === 0, "sync failed");
  const first = readFileSync(file, "utf8");
  const doc = JSON.parse(first);
  check(
    doc.providers.opencodex.models.length === 1 &&
      doc.providers.custom !== undefined,
    "merge lost providers",
  );
  check((await world.nmr(["models", "sync"])).code === 0, "second sync failed");
  equal(readFileSync(file, "utf8"), first, "second sync rewrote models");
  equal(mode(file), 0o600, "model mode");
  const listed = await world.nmr(["--list-models"]);
  check(
    listed.code === 0 && listed.stdout.includes("fixture-chat"),
    `list models: ${listed.stdout}${listed.stderr}`,
  );
}
