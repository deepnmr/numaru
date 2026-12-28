import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
let folder: string;
const message = (content: string) => JSON.stringify({ type: "message", message: { role: "user", content } });
const large = message("PRIVATE" + "한".repeat(400000));

function store(id: string, cwd: string, ...lines: string[]) {
  const file = join(folder, `${id}.jsonl`);
  writeFileSync(file, [JSON.stringify({ type: "session", id, cwd }), ...lines].join("\n"));
  return file;
}

beforeEach(() => {
  fake = createFake(waiting, upper);
  folder = join(fake.shared.agentDir(), "sessions");
  mkdirSync(folder, { recursive: true });
  store("valid", fake.home, message("MARK_valid"));
});
afterEach(() => fake.dispose());

for (const op of ["list", "read", "search"]) {
  const query = () => fake.call("session_history", { op, session: "valid", query: "MARK" });
  async function normal() {
    const result = await query();
    expect(result.isError).not.toBe(true);
    const data = JSON.parse(text(result));
    expect(data).toEqual(result.details);
    expect(Array.isArray(data)).toBe(op !== "read");
    expect(text(result)).toContain(op === "list" ? '"id":"valid"' : "MARK_valid");
    expect(text(result)).not.toMatch(/PRIVATE|foreign/);
    return data;
  }

  test(`${op} survives a non-string tool name in another workspace`, async () => {
    store("foreign", "/elsewhere", JSON.stringify({ type: "message", message: {
      role: "toolResult", toolName: { toString: 0 }, content: "PRIVATE",
    } }));
    await normal();
  });

  test(`${op} survives a giant foreign line without disclosing its source`, async () => {
    store("foreign", "/elsewhere", large, message("MARK_PRIVATE"));
    await normal();
    expect(fake.notes).toEqual([]);
  });

  test(`${op} resumes after a giant line and counts each line once`, async () => {
    store("valid", fake.home, message("MARK_before"), large, message("MARK_valid"), large);
    const data = await normal();
    if (op === "list") expect(data[0].messages).toBe(2);
    else expect(JSON.stringify(data)).toContain("MARK_before");
    expect(fake.notes).toHaveLength(1);
    expect(fake.notes[0]?.message.match(/\d+/g)).toEqual(["2", "0"]);
  });

  test(`${op} ignores an unreadable neighbor without exposing a count`, async () => {
    const file = store("foreign", "/elsewhere", message("PRIVATE"));
    chmodSync(file, 0);
    try {
      await normal();
      expect(fake.notes).toEqual([]);
    } finally { chmodSync(file, 0o600); }
  });
}
