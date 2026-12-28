import { expect, test } from "bun:test";
import { fixture, data, url } from "./support.ts";

test("irreversible clicks and Enter in forms ask before mutation; refusal preserves refs", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", { op: "open", url });
    const elements = data(
      await fake.call("browser", { op: "snapshot" }),
    ).elements;
    const deletion = elements.find((item) => item.name === "Delete")!;
    expect(
      (await fake.call("browser", { op: "click", ref: deletion.ref })).isError,
    ).toBe(true);
    fake.hasUI = true;
    fake.answers.confirm = false;
    expect(
      (await fake.call("browser", { op: "click", ref: deletion.ref })).isError,
    ).toBe(true);
    const input = elements.find((item) => item.name === "Name")!;
    expect(
      (
        await fake.call("browser", {
          op: "press",
          ref: input.ref,
          key: "Enter",
        })
      ).isError,
    ).toBe(true);
    fake.setSettings("browser", { confirmPatterns: ["Change"] });
    expect(
      (
        await fake.call("browser", {
          op: "click",
          ref: elements.find((item) => item.name === "Change")!.ref,
        })
      ).isError,
    ).toBe(true);
    fake.answers.confirm = true;
    expect(
      (await fake.call("browser", { op: "click", ref: deletion.ref })).isError,
    ).not.toBe(true);
    expect(
      (await fake.call("browser", { op: "click", ref: deletion.ref })).isError,
    ).toBe(true);
    const fresh = data(await fake.call("browser", { op: "snapshot" }));
    expect(fresh.elements[0]!.ref).not.toBe(elements[0]!.ref);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
