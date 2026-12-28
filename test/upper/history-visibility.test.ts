import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, Dirent, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
let root: string;
const updates: string[] = [];
const ops = ["list", "read", "search"];
const pad = "x".repeat(1048577);
const header = (id: string, cwd: string) => JSON.stringify({ type: "session", id, cwd });
const body = (content: string) => JSON.stringify({ type: "message", message: { role: "user", content } });
const huge = JSON.stringify({ type: "session", id: "other", cwd: "/elsewhere", pad });
function store(name: string, ...lines: string[]) {
  const file = join(root, name + ".jsonl");
  writeFileSync(file, lines.join("\n"));
  return file;
}
beforeEach(() => {
  fake = createFake(waiting, upper);
  root = join(fake.shared.agentDir(), "sessions");
  mkdirSync(root, { recursive: true });
  store("valid", header("valid", fake.home), body("MARK_valid"));
  const tool = fake.tools.get("session_history");
  if (!tool) throw new Error("missing history");
  const execute = tool.execute;
  tool.execute = (args, ctx) => execute(args, { ...ctx, update: s => updates.push(s) });
});
afterEach(() => fake.dispose());

async function call(op: string, session = "valid", crossWorkspace = false) {
  updates.length = fake.notes.length = 0;
  const result = await fake.call("session_history", { op, session, query: "MARK", crossWorkspace });
  return { result, updates: [...updates], notes: [...fake.notes] };
}

for (const [name, line, position] of [
  ["first", huge, 0], ["middle", huge, 1], ["last", huge, 2],
  ["truncated header", '{"type":"session","cwd":', 2],
  ["unknown", '{"type":"other",', 1],
  ["reordered", JSON.stringify({ id: "old", type: "message", pad }), 1],
] as const) {
  test(`ambiguous ${name} requires approval regardless of position`, async () => {
    const lines = [header("mixed", fake.home), body("MARK_private")];
    lines.splice(position, 0, line);
    store("mixed", ...lines);
    fake.hasUI = fake.answers.confirm = true;
    for (const op of ops) {
      const local = await call(op, "mixed");
      expect(text(local.result)).not.toMatch(/mixed|MARK_private/);
      expect(local.result.isError === true).toBe(op === "read");
      expect(local.updates).toEqual([]);
      expect(local.notes).toEqual([]);
      const all = await call(op, "mixed", true);
      expect(text(all.result)).toContain(op === "list" ? "mixed" : "MARK_private");
      expect(all.updates[0]?.match(/\d+/g)).toEqual(["1", "0"]);
      expect(all.notes.map(n => n.message)).toEqual(all.updates);
    }
  });
}

for (const [name, line] of [["custom", JSON.stringify({ type: "custom", data: pad })],
  ["truncated message", '{"type":"message","id":']] as const) {
  test(`${name} retains the local session`, async () => {
    for (const op of ops) {
      const lines = [header("valid", fake.home), body("MARK_valid")];
      store("valid", ...lines);
      const before = await call(op);
      store("valid", ...lines, line);
      const after = await call(op);
      expect(after.result).toEqual(before.result);
      expect(after.updates[0]?.match(/\d+/g)).toEqual(["1", "0"]);
      expect(after.notes.map(n => n.message)).toEqual(after.updates);
    }
  });
}

for (const state of ["large", "unreadable", "removed", "directory"]) {
  test(`${state} neighbor is indistinguishable from absence`, async () => {
    for (const op of ops) {
      const before = await call(op);
      expect(before.result.isError).not.toBe(true);
      const file = join(root, "neighbor.jsonl");
      if (state === "directory") mkdirSync(file);
      else store("neighbor", header("other", "/elsewhere"), body(pad));
      if (state === "unreadable" || state === "directory") chmodSync(file, 0);
      const original = Dirent.prototype.isFile;
      let removed = false;
      if (state === "removed") Dirent.prototype.isFile = function () {
        if (this.name === "neighbor.jsonl") { unlinkSync(file); removed = true; }
        return original.call(this);
      };
      try {
        expect(await call(op)).toEqual(before);
        if (state === "removed") expect(removed).toBe(true);
        else {
          fake.hasUI = fake.answers.confirm = true;
          const all = await call(op, "valid", true);
          expect(all.updates[0]?.match(/\d+/g)).toEqual(state === "large" ? ["1", "0"] : ["0", "1"]);
        }
      } finally {
        Dirent.prototype.isFile = original;
        if (!removed) {
          chmodSync(file, 0o700);
          if (state === "directory") rmSync(file, { recursive: true });
          else unlinkSync(file);
        }
      }
    }
  });
}

for (const op of ops) {
  test(`${op} treats absent and foreign paths alike but rejects escapes`, async () => {
    mkdirSync(join(root, "A"));
    const path = "A/f.jsonl";
    const absent = await call(op, path);
    const file = store("A/f", header("f", "/foreign"), body("MARK_other"));
    expect(await call(op, path)).toEqual(absent);
    if (op === "read") expect(text(absent.result)).toContain("Session not found");
    else expect(text(absent.result)).toBe("[]");
    unlinkSync(file);
    symlinkSync(fake.home, file);
    const escape = await call(op, path);
    expect(escape.result.isError).toBe(true);
    expect(text(escape.result)).toContain("outside");
  });
}

for (const [name, damaged] of [["A/f", huge], ["lost", '{"type":"session","id":']] as const) {
  test(`approved history recovers ${name} using its relative path`, async () => {
    mkdirSync(join(root, "A"));
    store(name, damaged, body("MARK_recovered"));
    const id = `file:${name}.jsonl`;
    for (const op of ops) {
      const local = await call(op, id);
      expect(text(local.result)).not.toContain(id);
      expect(text(local.result)).not.toContain("MARK_recovered");
      expect(local.notes).toEqual([]);
      expect(local.updates).toEqual([]);
    }
    fake.hasUI = fake.answers.confirm = true;
    const list = await call("list", "valid", true);
    expect(list.result.details).toContainEqual(expect.objectContaining({ id }));
    const hits = await call("search", "valid", true);
    expect(hits.result.details).toContainEqual(expect.objectContaining({ session: id, excerpt: "MARK_recovered" }));
    const read = await call("read", id, true);
    expect(read.result.details).toMatchObject({ session: id, messages: [{ text: "MARK_recovered" }] });
  });
}

test("a recovered root filename never shadows an existing session id", async () => {
  store("lost", body("MARK_recovered"));
  store("original", header("lost.jsonl", fake.home), body("MARK_original"));
  fake.hasUI = fake.answers.confirm = true;
  const list = await call("list", "valid", true);
  for (const [id, marker] of [["lost.jsonl", "MARK_original"], ["file:lost.jsonl", "MARK_recovered"]] as const) {
    expect(list.result.details).toContainEqual(expect.objectContaining({ id }));
    const read = await call("read", id, true);
    expect(text(read.result)).toContain(marker);
  }
});

test("path reads give one answer for inaccessible, unknown, foreign and absent files", async () => {
  const path = join(root, "target.jsonl");
  const absent = await call("read", path);
  expect(absent.result.isError).toBe(true);
  expect(text(absent.result)).toContain("Session not found");
  store("target", header("other", "/elsewhere"), body(pad));
  expect(await call("read", path)).toEqual(absent);
  store("target", header("target", fake.home), huge);
  expect(await call("read", path)).toEqual(absent);
  chmodSync(path, 0);
  try { expect(await call("read", path)).toEqual(absent); }
  finally { chmodSync(path, 0o600); }
});

test("the sessions root and global bounds are never treated as missing neighbors", async () => {
  chmodSync(root, 0);
  try {
    const { result } = await call("list");
    expect(result.isError).toBe(true);
    expect(text(result)).not.toContain(root);
  } finally { chmodSync(root, 0o700); }
  const now = Date.now;
  let first = true;
  try {
    Date.now = () => {
      if (!first) return now() + 6000;
      first = false;
      return now();
    };
    expect(text((await call("list")).result)).toContain("limit exceeded");
  } finally { Date.now = now; }
  mkdirSync(join(root, "nested"));
  for (let i = 0; i < 1001; i++) store(`nested/${i}`, "");
  expect(text((await call("list")).result)).toContain("scan limit exceeded");
});

for (const [name, actual, expected] of [
  ["plain", "ordinary", "ordinary"],
  ["dots", "a..b.jsonl", "a..b.jsonl"],
  ["path", "A/other.jsonl", "A/other.jsonl"],
  ["reserved", "file:valid.jsonl", "file:reserved.jsonl"],
  ["same", "duplicate", "file:same.jsonl"],
  ["lost", "", "file:lost.jsonl"],
] as const) {
  test(`stable history id for ${name} in full and filtered results`, async () => {
    fake.hasUI = fake.answers.confirm = true;
    mkdirSync(join(root, "A"));
    store("A/other", header("other", fake.home), body("MARK_other"));
    store("a..b", body("MARK_recovered"));
    store("original", header("lost.jsonl", fake.home), body("MARK_original"));
    store("second", header("duplicate", fake.home), body("MARK_second"));
    store(name, actual ? header(actual, fake.home) : '{"type":"session",', body("MARK_target"));
    for (const session of [undefined, "./" + name + ".jsonl", "file:" + name + ".jsonl"]) {
      for (const op of ["list", "search"]) {
        const result = await fake.call("session_history", { op, session, query: "MARK", crossWorkspace: true });
        const rows: {id?: string; session?: string; excerpt?: string}[] = JSON.parse(text(result));
        if (session) expect(rows).toHaveLength(1);
        const hit = rows.find(row => (row.id ?? row.session) === expected);
        expect(hit).toBeDefined();
        if (op === "search") expect(hit?.excerpt).toBe("MARK_target");
        const read = await call("read", hit?.id ?? hit?.session, true);
        expect(read.result.details).toMatchObject({ session: expected, messages: [{ text: "MARK_target" }] });
      }
    }
    if (name === "same") expect(text((await call("read", "file:second.jsonl", true)).result)).toContain("MARK_second");
  });
}

test("embedded dots alone never select a file", async () => {
  store("a..b", header("other", fake.home), body("MARK_other"));
  expect(text((await call("read", "a..b.jsonl")).result)).toContain("Session not found");
  expect(text((await call("read", "file:a..b.jsonl")).result)).toContain("MARK_other");
});

test("foreign id collisions never change local selection or notices", async () => {
  mkdirSync(join(root, "A"));
  store("A/local", header("local", fake.home), body("MARK_local"));
  for (const op of ops) {
    for (const id of ["valid", "A/local.jsonl"]) {
      const before = await call(op, id);
      const foreign = store("outside", header(id, "/elsewhere"), body("MARK_foreign"));
      expect(await call(op, id)).toEqual(before);
      unlinkSync(foreign);
    }
    expect((await call(op, "file:../out")).result.isError).toBe(true);
  }
});
