import { check, equal } from "../lib.mjs";
import { fakeOcx, install } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  fakeOcx(world);
  check((await world.nmr(["models", "sync"])).code === 0, "sync failed");
  const plain = await world.nmr(["doctor"]);
  check(plain.code === 0, plain.stdout + plain.stderr);
  const json = await world.nmr(["doctor", "--json"]);
  check(json.code === 0, json.stdout + json.stderr);
  const checks = JSON.parse(json.stdout).checks;
  for (const entry of checks)
    check(
      plain.stdout.includes(`${entry.status} ${entry.name}: ${entry.message}`),
      `different text for ${entry.name}`,
    );
  equal(
    checks.some((entry) => entry.status === "FAIL"),
    false,
    "healthy failure",
  );
}
