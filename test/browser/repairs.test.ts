import { expect, test } from "bun:test";
import { delimiter } from "node:path";
import { egoCommand } from "../../src/browser/resolve.ts";
import { data, fixture } from "./support.ts";

test("relative executable search entries are ignored", () => {
  const saved = process.env.PATH;
  try {
    process.env.PATH = ["", ".", "bin"].join(delimiter);
    expect(egoCommand()).toBeUndefined();
  } finally {
    process.env.PATH = saved;
  }
});

test("snapshots omit input values and recognize external form controls", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", {
      op: "open",
      url: `data:text/html,${encodeURIComponent('<form id="f"></form><input aria-label="Name" form="f" value="fixture-value"><input type="hidden" value="hidden-fixture">')}`,
    });
    const result = await fake.call("browser", { op: "snapshot" });
    expect(JSON.stringify(result)).not.toContain("fixture-value");
    expect(JSON.stringify(result)).not.toContain("hidden-fixture");
    expect(data(result).elements[0]?.value).toBeUndefined();
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
