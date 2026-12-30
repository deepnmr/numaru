import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMailbox } from "../../src/team/mail.ts";

test("an idle reader leaves an empty mailbox untouched during team deletion", async () => {
  const team = fs.mkdtempSync(join(tmpdir(), "team-remove-"));
  const inbox = join(team, "inbox", "ana");
  fs.mkdirSync(inbox, { recursive: true });
  const reader = createMailbox({ team, receiver: "ana", seen: () => false, inject: () => {} });
  // The lead has emptied the directory. Even a temporary reader lock can now make rmdir fail.
  const write = fs.writeFileSync;
  const writes = spyOn(fs, "writeFileSync").mockImplementation((file, data, options) => {
    write(file, data, options);
    if (String(file).startsWith(`${inbox}/`)) fs.rmdirSync(inbox);
  });
  try {
    await reader.poll();
    expect(() => fs.rmdirSync(inbox)).not.toThrow();
  } finally {
    writes.mockRestore();
    fs.rmSync(team, { recursive: true, force: true });
  }
});
