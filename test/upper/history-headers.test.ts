import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
beforeEach(() => { fake = createFake(waiting, upper); });
afterEach(() => fake.dispose());

function session(name: string, cwd: unknown, fields = {}, extra: unknown[] = []) {
  const dir = join(fake.shared.agentDir(), "sessions");
  mkdirSync(dir, { recursive: true });
  const header = { type: "session", id: name, cwd, ...fields };
  const records = [
    header,
    { type: "message", message: { role: "user", content: `MARK_${name}` } },
    ...extra.map((path) => ({ ...header, cwd: path })),
  ];
  writeFileSync(join(dir, `${name}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n"));
}

const history = (op: string, crossWorkspace = false, session = "old") =>
  fake.call("session_history", { op, session, query: "MARK_", crossWorkspace });

async function requiresApproval() {
  for (const op of ["list", "read", "search"]) {
    const local = await history(op);
    if (op === "read") expect(text(local)).toContain("Session not found");
    else expect(text(local)).toBe("[]");
    fake.hasUI = true;
    fake.answers.confirm = false;
    expect((await history(op, true)).isError).toBe(true);
    fake.answers.confirm = true;
    expect(text(await history(op, true))).toContain(op === "list" ? '"id":"old"' : "MARK_old");
  }
}

test("array cwd cannot impersonate the current workspace", async () => {
  session("old", [fake.home]);
  await requiresApproval();
});

test("object cwd requires approval even when it cannot be converted to text", async () => {
  session("old", { toString: 0 });
  await requiresApproval();
});

test("damaged headers do not hide a valid neighbor or invent ids and timestamps", async () => {
  session("valid", fake.home);
  session("bad", { toString: 0 });
  session("badid", fake.home, { id: ["invented"] });
  session("badtime", fake.home, { timestamp: ["invented"] });
  const listed = await history("list");
  expect(listed.isError).not.toBe(true);
  expect(text(listed)).toContain('"id":"valid"');
  expect(text(listed)).not.toContain("invented");
  expect(text(await history("read", false, "valid"))).toContain("MARK_valid");
  expect(text(await history("search"))).toContain("MARK_valid");
});

test("conflicting headers cannot reassign earlier messages", async () => {
  session("old", join(fake.home, "other"), {}, [fake.home, fake.home]);
  await requiresApproval();
});

test("a conflicting later header also invalidates the first workspace", async () => {
  session("old", fake.home, {}, [join(fake.home, "other")]);
  await requiresApproval();
});

test("headless history never calls confirm", async () => {
  const context = fake.context();
  let calls = 0;
  const ui = { ...context.ui, hasUI: false, confirm: async () => { calls++; return false; } };
  const tool = fake.tools.get("session_history")!;
  const result = await tool.execute({ op: "list", crossWorkspace: true }, {
    ...context, ui, toolCallId: "headless", update: () => {},
  });
  expect(result.isError).toBe(true);
  expect(calls).toBe(0);
});
