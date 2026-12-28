import { join } from "node:path";
import { check } from "../lib.mjs";
import { install, privateWrite } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  const path = join(world.agentDir(), "layer-data/numaru/settings.json");
  privateWrite(path, JSON.stringify({ models: { strictModel: "broken" } }));
  const run = await world.nmr(["doctor"]);
  check(
    run.code === 1 &&
      run.stdout.includes(path) &&
      run.stdout.includes("strictModel"),
    run.stdout + run.stderr,
  );
  privateWrite(path, "{ broken JSON");
  const syntax = await world.nmr(["doctor"]);
  check(
    syntax.code === 1 && syntax.stdout.includes(path),
    syntax.stdout + syntax.stderr,
  );
}
