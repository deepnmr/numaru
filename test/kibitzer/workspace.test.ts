import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { presetRules } from "../../src/guard/preset.ts";
import type { Rule } from "../../src/guard/shell-rules.ts";
import { effective, defaults } from "../../src/kibitzer/settings.ts";
import { readFile, searchFiles, type Access } from "../../src/kibitzer/workspace.ts";

const open: Access = { policy: { rules: [], default: "allow" }, closed: [], transcripts: [] };

test("the project search takes patterns, honours gitignore and has a time limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-scan-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "const Port = 8080;\nport");
    writeFileSync(join(root, "ignored.txt"), "port");
    writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
    expect(await searchFiles(root, open, "port\\b", ".", true)).toContain("ignored.txt:1");
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    expect(await searchFiles(root, open, "^const \\w+ = \\d{4}")).toBe("src/a.ts:1: const Port = 8080;");
    expect(await searchFiles(root, open, "port", ".", true)).not.toContain("ignored");
    expect(() => searchFiles(root, open, "(")).toThrow();
    expect(await searchFiles(root, open, "port", ".", false, 0)).toContain("took too long");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tracked folder that is a link by now leads the search neither out of the project nor to a hidden folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-scan-"));
  const outside = mkdtempSync(join(tmpdir(), "numaru-outside-"));
  const git = (...args: string[]) => expect(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode).toBe(0);
  try {
    for (const name of ["docs", "notes", "moved", "real", ".private"]) mkdirSync(join(root, name));
    for (const name of ["docs", "notes", "moved"]) writeFileSync(join(root, name, "a.txt"), "needle tracked");
    writeFileSync(join(root, "plain.txt"), "needle plain");
    git("init", "-q");
    git("add", ".");
    writeFileSync(join(outside, "a.txt"), "needle outside");
    writeFileSync(join(root, ".private", "a.txt"), "needle hidden");
    writeFileSync(join(root, "real", "a.txt"), "needle inside");
    for (const [name, target] of [["docs", outside], ["notes", ".private"], ["moved", "real"]] as const) {
      rmSync(join(root, name), { recursive: true });
      symlinkSync(target, join(root, name));
    }
    expect((await searchFiles(root, open, "needle")).split("\n")).toEqual(["moved/a.txt:1: needle inside", "plain.txt:1: needle plain", "real/a.txt:1: needle inside"]);
  } finally {
    for (const dir of [root, outside]) rmSync(dir, { recursive: true, force: true });
  }
});

test("files the read and grep rules deny or ask about are left out of the search, by every name of the project", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "numaru-scan-")));
  const root = join(base, "real");
  const link = join(base, "link");
  try {
    mkdirSync(join(root, "Secret"), { recursive: true });
    symlinkSync(root, link);
    for (const name of ["a.txt", "b.txt", "c.txt", "Secret/d.txt"]) writeFileSync(join(root, name), "needle");
    const found = async (from: string, rules: Rule[], fallback: Rule["action"] = "allow") =>
      (await searchFiles(from, { ...open, policy: { rules, default: fallback } }, "needle")).split("\n").map((line) => line.replace(/:1: needle$/, "")).sort();
    const all = ["Secret/d.txt", "a.txt", "b.txt", "c.txt"];
    const rule = (tool: string, action: Rule["action"], match?: string): Rule => ({ tool, action, ...(match ? { match } : {}) });
    expect(await found(root, presetRules())).toEqual(all);
    expect(await found(root, [rule("read", "deny", "*/a.txt"), rule("grep", "ask", "*/b.txt"), rule("*", "deny", "*/secret/*")])).toEqual(["c.txt"]);
    expect(await found(root, [rule("edit", "deny", "*/a.txt"), rule("bash", "ask", "*")])).toEqual(all);
    for (const from of [root, link])
      expect(await found(from, [rule("read", "deny", `${root}/a.txt`), rule("read", "deny", `${link}/b.txt`)])).toEqual(from === link ? ["Secret/d.txt", "c.txt"] : ["Secret/d.txt", "b.txt", "c.txt"]);
    expect(await found(root, [rule("grep", "deny")])).toEqual(["No match."]);
    expect(await found(root, [rule("grep", "allow", "*/a.txt"), rule("read", "deny")])).toEqual(["a.txt"]);
    expect(await found(root, [rule("grep", "allow", "*"), rule("read", "ask", "*/a.txt")])).toEqual(["Secret/d.txt", "b.txt", "c.txt"]);
    expect(await found(root, [], "ask")).toEqual(["No match."]);
    expect(await found(root, [rule("grep", "allow")], "deny")).toEqual(all);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("closed folders and saved conversations are neither read nor searched, wherever the project is and however they are named", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "numaru-scan-")));
  const file = (...path: string[]) => {
    mkdirSync(join(base, ...path.slice(0, -1)), { recursive: true });
    writeFileSync(join(base, ...path), "needle");
  };
  try {
    file("home", "agent", "sessions", "other.jsonl");
    file("home", "memory", "note.md");
    file("home", "talks", "sub", "old.jsonl");
    file("home", "work", "a.txt");
    file("home", "work", "data.jsonl");
    symlinkSync(join(base, "home"), join(base, "alias"));
    const access: Access = { ...open, closed: ["agent", "memory", "missing"].map((name) => join(base, "alias", name)), transcripts: [join(base, "alias", "talks")] };
    const home = join(base, "home");
    expect((await searchFiles(home, access, "needle")).split("\n")).toEqual(["work/a.txt:1: needle", "work/data.jsonl:1: needle"]);
    for (const path of ["agent/sessions/other.jsonl", "memory/note.md", "talks/sub/old.jsonl"]) expect(() => readFile(home, access, path)).toThrow("cannot be read");
    // The project is a closed folder itself, or lies in one.
    for (const root of [join(home, "agent"), join(home, "agent", "sessions")]) {
      expect(() => readFile(root, access, root.endsWith("agent") ? "sessions/other.jsonl" : "other.jsonl")).toThrow("cannot be read");
      expect(() => searchFiles(root, access, "needle")).toThrow("cannot be read");
    }
    // Conversations saved in the project folder do not close the project.
    const beside: Access = { ...access, transcripts: [join(home, "work")] };
    expect(await searchFiles(join(home, "work"), beside, "needle")).toBe("a.txt:1: needle");
    expect(() => readFile(join(home, "work"), beside, "data.jsonl")).toThrow("cannot be read");
    expect(readFile(join(home, "work"), beside, "a.txt")).toBe("needle");
    file("home", "work", "sub", "older.jsonl");
    expect(() => readFile(join(home, "work"), beside, "sub/older.jsonl")).toThrow("cannot be read");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a project can have its own values", () => {
  const settings = { ...defaults, projects: { "/p": { maxItems: 1, eventCaps: { prompt: 10 } } } };
  expect(effective(settings, "/p")).toMatchObject({ maxItems: 1, toolBudget: 8, eventCaps: { prompt: 10, assistant: 1500 } });
  expect(effective(settings, "/q").maxItems).toBe(2);
});
