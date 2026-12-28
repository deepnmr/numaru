import { expect, test } from "bun:test";
import { fixture } from "./support.ts";

test("YOLO permits explicit plan execution headlessly but not rejected plans", async () => {
  const { fake, save, phases } = fixture();
  try {
    save();
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(0);
    fake.flags.set("yolo", true);
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(1);
    expect(phases).toHaveLength(1);
    save({ status: "rejected" });
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(1);
    expect(fake.notes.at(-1)?.message).toContain("rejected");
  } finally { fake.dispose(); }
});
