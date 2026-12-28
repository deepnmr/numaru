import { expect, test } from "bun:test";
import { createFake } from "../support/fake-api.ts";
import {
  createAside,
  asideInvocation,
  type AsideRequest,
} from "../../src/aside/index.ts";
test("aside is independent while busy and caps recent context", async () => {
  let request: AsideRequest | undefined;
  const fake = createFake(
    createAside(async (value) => {
      request = value;
      return "4";
    }),
  );
  try {
    fake.idle = false;
    fake.setSettings("aside", { contextChars: 5 });
    const base = fake.context;
    const context = base();
    context.session.messages = () => [
      { role: "user", text: "older newest", model: undefined },
    ];
    await fake.commands.get("aside")!.run("what is 2+2", context);
    expect(request?.prompt).toContain('"ewest"');
    expect(request?.prompt).not.toContain("older");
    expect(request?.model).toEqual(fake.model);
    expect(fake.notes.at(-1)?.message).toBe("4");
    expect(fake.sent).toHaveLength(0);
    expect(fake.entries).toHaveLength(0);
    expect(fake.idle).toBe(false);
    const invocation = asideInvocation([
      "runtime",
      "/absolute/entry",
      "--layer",
      "/provider",
    ]);
    expect(invocation.args).toContain("--no-tools");
    expect(invocation.args).toContain("--no-session");
    expect(invocation.args).toContain("--no-context-files");
    expect(invocation.args).toContain("/provider");
  } finally {
    fake.dispose();
  }
});

test("aside never grants layer trust implicitly", () => {
  const unapproved = asideInvocation([
    "runtime",
    "/absolute/entry",
    "--layer",
    "./provider",
  ]);
  expect(unapproved.args).not.toContain("--trust-layer");
  const approved = asideInvocation([
    "runtime",
    "/absolute/entry",
    "--layer",
    "./provider",
    "--trust-layer",
  ]);
  expect(approved.args).toContain("--trust-layer");
  expect(approved.args).not.toContain("./provider");
});
