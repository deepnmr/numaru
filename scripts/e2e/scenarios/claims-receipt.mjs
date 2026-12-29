// An answer that claims passing tests without a check: by default only a verdict is written into the session; with
// claims.nudge the hint is written too, at the same boundary, and the next request of the model carries it.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

const entries = (world) =>
  world
    .sessionFiles()
    .flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
    .filter((entry) => entry.type === "custom" || entry.type === "custom_message");

export default async function scenario(world) {
  world.script([
    { match: "^fix it$", text: "Fixed it. All tests pass." },
    { match: "^check it$", toolCalls: [{ name: "bash", arguments: { command: "node scripts/test.mjs" } }] },
    { onTool: "^bash$", text: "All tests pass." },
    { text: "ok" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  mkdirSync(join(world.work, "scripts"));
  writeFileSync(join(world.work, "scripts", "test.mjs"), 'console.log("3 pass\\n0 fail");\n');
  const quiet = await world.ask("fix it");
  check(quiet.code === 0, quiet.stderr);
  const shadow = entries(world);
  equal(
    shadow.filter((entry) => entry.customType?.startsWith("numaru:claim")).map((entry) => [entry.type, entry.customType, entry.data?.flagged, entry.data?.nudged]),
    [["custom", "numaru:claims", true, false]],
    "in shadow mode only the verdict is written",
  );

  world.settings({ kibitzer: { enabled: false }, claims: { nudge: true } });
  const loud = await world.ask("fix it", { args: ["--session", world.sessionFiles()[0]] });
  check(loud.code === 0, loud.stderr);
  const told = entries(world).filter((entry) => entry.customType === "numaru:claim-receipt");
  equal(told.length, 1, "the hint is written once");
  check(told[0].content.includes("<claim-receipt>") && told[0].content.includes("All tests pass."), JSON.stringify(told[0]));
  const next = await world.ask("check it", { args: ["--session", world.sessionFiles()[0]] });
  check(next.code === 0, next.stderr);
  const verdicts = entries(world).filter((entry) => entry.customType === "numaru:claims");
  equal([verdicts.length, verdicts.at(-1)?.data?.flagged, entries(world).filter((entry) => entry.customType === "numaru:claim-receipt").length], [3, false, 1], "a check that ran supports the claim");
  const seen = world.modelLog().filter((record) => record.kind === "context_with_system").at(-1);
  check(JSON.stringify(seen ?? {}).includes("<claim-receipt>"), "the next request of the model carries the hint");
}
