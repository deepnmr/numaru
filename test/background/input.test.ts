import { expect, test } from "bun:test";
import { text } from "../support/fake-api.ts";
import { done, setup, start } from "./support.ts";

test("stdin is a pipe and completed commands reject input", async () => {
  const fake = setup();
  fake.hasUI = true;
  fake.answers.confirm = true;
  try {
    const { id } = await start(
      fake,
      "read line; printf 'received:%s' \"$line\"",
    );
    expect(
      (await fake.call("bg_input", { id, text: "hello\n" })).isError,
    ).toBeUndefined();
    await done(fake, id);
    expect(text(await fake.call("bg_output", { id }))).toContain(
      "received:hello",
    );
    expect((await fake.call("bg_input", { id, text: "again" })).isError).toBe(
      true,
    );
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
