import { expect, test } from "bun:test";
import { fixture, data, url } from "./support.ts";

test("password values and arbitrary script or storage operations cannot leave browser", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", { op: "open", url });
    const snapshot = await fake.call("browser", { op: "snapshot" });
    expect(JSON.stringify(snapshot)).not.toContain("PRIVATE_PASSWORD_MARKER");
    expect(data(snapshot).elements.some((item) => item.name === "Name")).toBe(
      true,
    );
    for (const op of ["evaluate", "cookies", "storage", "passwords"])
      expect((await fake.call("browser", { op })).isError).toBe(true);
    fake.shared.provide("guard", {
      redact: (text: string) => ({
        text: text.replaceAll("Local test", "MASKED"),
        masked: 1,
      }),
    });
    expect(
      JSON.stringify(await fake.call("browser", { op: "snapshot" })),
    ).toContain("MASKED");
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
