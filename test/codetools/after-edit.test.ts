import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fake } from "../support/fake-api.ts";
import { dispose, fixture, pids } from "./support.ts";

async function added(fake: Fake, path = "main.ts", isError = false): Promise<string | undefined> {
  const [result] = await fake.fire("tool_result", {
    toolName: "edit",
    toolCallId: "edit",
    input: { path, oldText: "a", newText: "b" },
    content: [{ type: "text", text: "done" }],
    isError,
  });
  const content = (result as { content?: { text: string }[] } | undefined)?.content;
  if (content) expect(content[0]!.text).toBe("done");
  return content?.[1]?.text;
}
const missing = { typescript: { command: "numaru-impossible-server", args: [], extensions: [".ts"] } };

test("the errors of an edited file follow the result of the edit", async () => {
  const fake = fixture();
  try {
    expect(await added(fake)).toMatch(/reports errors in main\.ts.*\nmain\.ts:1:1 é漢 first/);
    expect(await added(fake, "main.ts", true)).toBeUndefined();
    fake.setSettings("codetools", { afterEdit: false });
    expect(await added(fake)).toBeUndefined();
  } finally {
    await dispose(fake);
  }
});

test("a clean, silent or foreign file adds nothing", async () => {
  for (const mode of ["bridge", "silent"]) {
    const fake = fixture(mode);
    try {
      expect(await added(fake)).toBeUndefined();
      writeFileSync(join(fake.home, "note.txt"), "x");
      expect(await added(fake, "note.txt")).toBeUndefined();
    } finally {
      await dispose(fake);
    }
  }
});

test("errors of the text before are not presented as errors of the edit", async () => {
  const fake = fixture("only-first");
  fake.setSettings("codetools", { diagnosticsWaitMs: 400 });
  try {
    await added(fake);
    writeFileSync(join(fake.home, "main.ts"), "new");
    expect(await added(fake)).toMatch(/has not answered for the new text.*edit itself is not affected/);
  } finally {
    await dispose(fake);
  }
});

test("an untrusted folder starts no server and asks nothing", async () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [] });
  try {
    expect(await added(fake)).toBeUndefined();
    expect(pids(fake)).toHaveLength(0);
  } finally {
    await dispose(fake);
  }
});

test("a missing server is mentioned once, and only in a project", async () => {
  const fake = fixture();
  fake.setSettings("codetools", { servers: missing });
  try {
    expect(await added(fake)).toBeUndefined();
    writeFileSync(join(fake.home, "package.json"), "{}");
    expect(await added(fake)).toMatch(/not affected.*Install: .*Ask the user/s);
    expect(await added(fake)).toBeUndefined();
  } finally {
    await dispose(fake);
  }
});
