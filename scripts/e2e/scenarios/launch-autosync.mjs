import { rmSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { fakeOcx, install } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  // A new home on a machine without ocx starts without a model warning.
  const fresh = await world.nmr(["models", "sync", "--auto"], {
    env: { PATH: world.bin + ":/usr/bin:/bin" },
  });
  check(
    fresh.code === 0 && !fresh.stderr.includes("WARN models:"),
    "a home that never used opencodex was warned: " + fresh.stderr,
  );
  const count = fakeOcx(world);
  check((await world.ask("first")).code === 0, "first launch failed");
  equal(count(), 1, "first launch export");
  check((await world.ask("fresh")).code === 0, "fresh launch failed");
  equal(count(), 1, "fresh launch called exporter");
  for (const name of ["models.json", ".models-sync.json", ".models-sync-next"])
    rmSync(join(world.agentDir(), name), { force: true });
  fakeOcx(world, true);
  const failed = await world.ask("export failure");
  check(
    failed.code === 0 && failed.answer.includes("export failure"),
    "export failure stopped session",
  );
  equal(
    failed.stderr.split("\n").filter((line) => line.startsWith("WARN models:"))
      .length,
    1,
    "warning lines",
  );
  // This home has used opencodex since its first launch, so losing the exporter is reported.
  // The failed export above left no models.json, so one working sync puts the mark of that use back.
  fakeOcx(world);
  check((await world.ask("used again")).code === 0, "renewed launch failed");
  for (const name of [".models-sync.json", ".models-sync-next"])
    rmSync(join(world.agentDir(), name), { force: true });
  // The search path holds the folder of the fake alone: an ocx installed on this machine would stand in for it.
  rmSync(join(world.bin, "ocx"));
  world.extraEnv.PATH = `${world.bin}:/usr/bin:/bin`;
  const missing = await world.ask("missing exporter");
  check(missing.code === 0, "missing exporter stopped session");
  equal(
    missing.stderr.split("\n").filter((line) => line.startsWith("WARN models:"))
      .length,
    1,
    "missing exporter warnings",
  );
}
