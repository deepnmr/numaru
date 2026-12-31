import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { planEdit, separateArguments, Unchanged } from "../../src/memory/edit.ts";
import { headerProblem, maskSecrets, parseFile, renderFile, repoPath, secretLike } from "../../src/memory/files.ts";
import { DirtyMemory, dropAbandoned, git, GitLocked, Repo } from "../../src/memory/repo.ts";
import { seeds } from "../../src/memory/prompts.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fresh() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "memory-repo-")));
  temps.push(base);
  const repo = new Repo(base, "work-1");
  repo.init(seeds());
  const edit = (op: string, args: Record<string, unknown>) => repo.write(() => planEdit(repo, op, args), "a reason");
  return { base, repo, edit };
}

/** Runs `work` with a git in front of the real one that fails `times` times at `command`, and returns how often it was asked for that. */
function failing(base: string, command: string, times: number, message: string, work: () => void): number {
  const bin = join(base, "bin");
  const calls = join(base, "calls");
  mkdirSync(bin, { recursive: true });
  writeFileSync(calls, "");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nfor word in "$@"; do\n  if [ "$word" = ${command} ]; then\n    echo x >> '${calls}'\n    if [ "$(wc -l < '${calls}')" -le ${times} ]; then echo '${message}' >&2; exit 128; fi\n    break\n  fi\ndone\nexec '${Bun.which("git")}' "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    work();
  } finally {
    process.env.PATH = path;
  }
  return readFileSync(calls, "utf8").length / 2;
}
const pruned = "error: unable to create temporary file: No such file or directory";

test.each(["add", "commit"])("git %s is tried again when the upkeep has just removed an empty object folder", (command) => {
  const { base, repo, edit } = fresh();
  const start = repo.head();
  const began = Date.now();
  expect(failing(base, command, 4, pruned, () => edit("create", { file_path: "reference/a.md", description: "A", file_text: "text" }))).toBe(5);
  expect(Date.now() - began).toBeGreaterThanOrEqual(375);
  expect(repo.log(`${start}..HEAD`)).toHaveLength(1);
  expect(repo.status()).toEqual([]);
});

test("after five failures the change is taken back, and another failure is not tried again", () => {
  const { base, repo, edit } = fresh();
  const start = repo.head();
  const create = () => expect(() => edit("create", { file_path: "reference/a.md", description: "A", file_text: "text" })).toThrow("git add failed");
  expect(failing(base, "add", 99, pruned, create)).toBe(5);
  expect(failing(base, "add", 99, "fatal: something else", create)).toBe(1);
  expect([repo.head(), repo.read("reference/a.md"), repo.status()]).toEqual([start, undefined, []]);
});

test("changes made by hand are taken over although an object folder was just removed", () => {
  const { base, repo } = fresh();
  writeFileSync(join(repo.dir, "reference-note.txt"), "by hand");
  expect(failing(base, "commit", 1, pruned, () => expect(repo.adopt()?.paths).toEqual(["reference-note.txt"]))).toBe(2);
});

test("every edit is one commit; read_only files and repeated names are refused", () => {
  const { repo, edit } = fresh();
  const start = repo.head();
  expect(edit("create", { file_path: "reference/build", description: "Build: how", file_text: "one\ntwo" })?.paths).toEqual(["reference/build.md"]);
  expect(repo.read("reference/build.md")).toBe('---\ndescription: "Build: how"\n---\none\ntwo');
  edit("str_replace", { file_path: "reference/build.md", old_string: "two", new_string: "2" });
  edit("insert", { file_path: "reference/build.md", insert_line: 2, insert_text: "middle" });
  edit("update_description", { file_path: "reference/build.md", description: "Changed" });
  expect(repo.read("reference/build.md")).toBe("---\ndescription: Changed\n---\none\nmiddle\n2");
  expect(() => edit("create", { file_path: "reference/build.md", description: "x" })).toThrow("already exists");
  expect(() => edit("str_replace", { file_path: "reference/build.md", old_string: "zzz", new_string: "" })).toThrow("not found");
  edit("rename", { old_path: "reference/build.md", new_path: "reference/make.md" });
  expect(repo.read("reference/build.md")).toBeUndefined();
  repo.write(() => new Map([["reference/fixed.md", "---\ndescription: Fixed\nread_only: true\n---\nstays"]]), "seed");
  for (const [op, more] of [["str_replace", { old_string: "stays", new_string: "x" }], ["delete", {}], ["update_description", { description: "x" }]] as const)
    expect(() => edit(op, { file_path: "reference/fixed.md", ...more })).toThrow("read_only");
  expect(() => edit("delete", { file_path: "reference" })).toThrow("read_only");
  edit("delete", { file_path: "reference/make.md" });
  expect(repo.log(`${start}..HEAD`)).toHaveLength(7);
  expect(repo.status()).toEqual([]);
});

test("the same lines inserted twice are kept once, and the second insert commits nothing", () => {
  const { repo, edit } = fresh();
  const start = repo.head();
  edit("insert", { file_path: "system/human.md", insert_line: 1, insert_text: "- likes tea" });
  expect(() => edit("insert", { file_path: "system/human.md", insert_line: 5, insert_text: "- likes tea" })).toThrow(Unchanged);
  expect(repo.log(`${start}..HEAD`)).toHaveLength(1);
  expect(repo.read("system/human.md")!.split("\n").filter((line) => line === "- likes tea")).toHaveLength(1);
  // Part of a line is not the same block.
  edit("insert", { file_path: "system/human.md", insert_line: 1, insert_text: "- likes" });
  expect(repo.log(`${start}..HEAD`)).toHaveLength(2);
});

test("a file without front matter gets one from update_description; the other edits say so", () => {
  const { repo, edit } = fresh();
  repo.write(() => new Map([["reference/plain.md", "by hand\nsecond line"], ["reference/buried.md", "\n\n---\ndescription: Below\n---\ntext"], ["reference/gone.md", "no header"]]), "by hand");
  expect(() => edit("str_replace", { file_path: "reference/plain.md", old_string: "by", new_string: "with" })).toThrow("update_description");
  expect(() => edit("insert", { file_path: "reference/plain.md", insert_line: 1, insert_text: "x" })).toThrow("update_description");
  edit("update_description", { file_path: "reference/plain.md", description: "Written by hand" });
  expect(repo.read("reference/plain.md")).toBe("---\ndescription: Written by hand\n---\nby hand\nsecond line");
  edit("str_replace", { file_path: "reference/plain.md", old_string: "by", new_string: "with" });
  expect(parseFile(repo.read("reference/plain.md")!).body).toBe("with hand\nsecond line");
  expect(() => edit("update_description", { file_path: "reference/buried.md", description: "x" })).toThrow("blank lines");
  edit("delete", { file_path: "reference/gone.md" });
  expect(repo.read("reference/gone.md")).toBeUndefined();
});

test("a patch adds, changes, moves and deletes files together, or does nothing", () => {
  const { repo, edit } = fresh();
  const patch = (...lines: string[]) => edit("apply_patch", { input: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
  patch("*** Add File: notes/a.md", "+alpha", "+beta", "+gamma", "*** Add File: notes/b.md", "+---", "+description: B", "+---", "+text");
  expect(parseFile(repo.read("notes/a.md")!)).toEqual({ header: { description: "Memory notes/a", extra: {} }, body: "alpha\nbeta\ngamma" });
  patch("*** Update File: notes/a.md", "*** Move to: notes/c.md", "@@", " alpha", "-beta", "+BETA", "@@", "-gamma", "*** Delete File: notes/b.md");
  expect(parseFile(repo.read("notes/c.md")!).body).toBe("alpha\nBETA");
  expect([repo.read("notes/a.md"), repo.read("notes/b.md")]).toEqual([undefined, undefined]);
  const head = repo.head();
  expect(() => patch("*** Add File: notes/d.md", "+x", "*** Update File: notes/c.md", "@@", "-nowhere", "+y")).toThrow("not found");
  expect(repo.head()).toBe(head);
  expect(repo.read("notes/d.md")).toBeUndefined();
  for (const bad of ["*** Update File: notes/c.md", "nonsense", "*** Add File: ../out.md\n+x"]) expect(() => patch(bad)).toThrow();
});

test("paths stay inside the memory, also through links", () => {
  const { base, repo } = fresh();
  expect(repoPath(repo.dir, "memory/notes/x", "path")).toBe("notes/x.md");
  expect(repoPath(repo.dir, join(repo.dir, "notes/x.md"), "path")).toBe("notes/x.md");
  for (const path of ["", "../x", "/etc/hosts", "a/../../b", ".git/config", "a/.GIT/x", "~/x", "x.txt", "a\0b"]) expect(() => repoPath(repo.dir, path, "path")).toThrow();
  symlinkSync(base, join(repo.dir, "out"));
  expect(() => repoPath(repo.dir, "out/x", "path")).toThrow("link");
});

test("a change that was cut off is taken back; work of somebody else is never touched", () => {
  const { repo, edit } = fresh();
  // As if the process had died after writing the file and before the commit.
  const text = "---\ndescription: Half\n---\nhalf";
  writeFileSync(join(repo.dir, "reference/half.md"), text);
  const sum = new Bun.CryptoHasher("sha256").update(text).digest("hex");
  writeFileSync(join(repo.runtime, "pending-write.json"), JSON.stringify({ files: { "reference/half.md": sum } }));
  edit("create", { file_path: "reference/next.md", description: "Next" });
  expect(existsSync(join(repo.dir, "reference/half.md"))).toBe(false);
  writeFileSync(join(repo.dir, "reference/mine.md"), "by hand");
  expect(() => edit("create", { file_path: "reference/other.md", description: "Other" })).toThrow(DirtyMemory);
  expect(repo.read("reference/mine.md")).toBe("by hand");
  expect(repo.read("reference/other.md")).toBeUndefined();
});

test("nothing secret-shaped is committed, however it is split", () => {
  const { repo, edit } = fresh();
  const head = repo.head();
  const key = ["gh", "p_", "a".repeat(36)].join("");
  for (const text of [key, `${key.slice(0, 9)}\u200b${key.slice(9)}`, ["pass", "word: hunter2hunter2"].join("")]) {
    expect(secretLike(text)).toBe(true);
    expect(() => edit("create", { file_path: "reference/x.md", description: "X", file_text: text })).toThrow("secret");
  }
  expect(repo.head()).toBe(head);
  expect(repo.status()).toEqual([]);
  expect(secretLike("The token: 5 is used. Password rules changed.")).toBe(false);
});

test("the hook for commits by hand checks headers, skills and keys", () => {
  const { repo } = fresh();
  const attempt = (path: string, text: string) => {
    mkdirSync(join(repo.dir, path, ".."), { recursive: true });
    writeFileSync(join(repo.dir, path), text);
    repo.run(["add", "-A"]);
    const result = repo.run(["commit", "-m", "by hand"], { accept: "any" });
    if (result.code !== 0) repo.run(["reset", "--quiet", "--hard"]);
    return result.code === 0 ? "ok" : `${result.stdout}${result.stderr}`;
  };
  expect(attempt("reference/a.md", "no header")).toContain("needs front matter");
  expect(attempt("reference/a.md", "---\nkind: x\n---\n")).toContain("needs a one-line description");
  expect(attempt("reference/a.md", "---\ndescription: a: b\n---\n")).toContain("put quotes");
  expect(attempt("skills/flat.md", "x")).toContain("a skill is a folder");
  expect(attempt("notes/k.md", ["AK", "IA", "A".repeat(16)].join(""))).toContain("looks like a key");
  expect(attempt("reference/a.md", '---\ndescription: "a: b"\n---\nfine')).toBe("ok");
  expect(attempt('system/a"b.md', "no header")).toContain("cannot hold quotes, backslashes or control characters");
  expect(attempt("notes/a\\b.md", "x")).toContain("cannot hold quotes");
  expect(attempt("system/dup.md", "---\ndescription: one\ndescription: two\n---\nx")).toContain("the key description more than once");
  expect(attempt("notes/dup.md", "---\ndescription: one\nkind: a\nkind: b\n---\nx")).toContain("the key kind more than once");
  mkdirSync(join(repo.dir, "notes"), { recursive: true });
  symlinkSync("../reference/a.md", join(repo.dir, "notes/link.md"));
  expect(attempt("notes/plain.md", "x")).toContain("notes/link.md: a memory file must be a plain file");
  expect(attempt("notes/plain.md", "x")).toBe("ok");
});

test("headers keep unknown keys and survive a strict reader", () => {
  for (const description of ["Plain words", "with: colon", "# hash", "true", "12", 'quote " inside', "끝:", "a\u2028b"]) {
    const text = renderFile({ header: { description, extra: { version: "0.1.0" } }, body: "b" });
    expect(parseFile(text)).toEqual({ header: { description, extra: { version: "0.1.0" } }, body: "b" });
    expect(headerProblem(text)).toBeUndefined();
  }
  for (const bad of ["x", "---\nname: x\n---\n", "---\ndescription: a\ndescription: b\n---\n", "---\ndescription: >\n  folded\n---\n", "---\ndescription: a: b\n---\n"]) expect(headerProblem(bad)).toBeDefined();
  for (const text of seeds().values()) expect(headerProblem(text!)).toBeUndefined();
});

test("arguments that slipped into one another are separated", () => {
  const { args, moved } = separateArguments({ op: "create", description: 'Short</description>\n<parameter name="file_text">Body' });
  expect([args.description, args.file_text, moved]).toEqual(["Short", "Body", ["file_text"]]);
  expect(separateArguments({ description: "a <b>" }).moved).toEqual([]);
});

test("records without a memory go after a week, a memory never does", () => {
  const { base, repo } = fresh();
  const left = join(base, "memory/agents/passing/runtime/transcripts/s");
  mkdirSync(left, { recursive: true });
  expect(dropAbandoned(base)).toEqual([]);
  expect(dropAbandoned(base, Date.now() + 8 * 86_400_000)).toEqual(["passing"]);
  expect(repo.exists()).toBe(true);
  utimesSync(repo.dir, 0, 0);
  expect(statSync(repo.root).mode & 0o777).toBe(0o700);
});

test("a git lock of a writer that was killed is removed; any other one stops the change and is named", async () => {
  const { repo, edit } = fresh();
  const lock = join(repo.dir, ".git", "index.lock");
  const mark = join(repo.runtime, "locks", "at-work");
  writeFileSync(lock, "");
  expect(() => edit("create", { file_path: "reference/a.md", description: "A" })).toThrow(/index\.lock.*\/memory unlock/);
  expect(existsSync(lock)).toBe(true);
  expect(existsSync(join(repo.dir, "reference/a.md"))).toBe(false);
  expect(existsSync(mark)).toBe(false);
  // The mark shows that the writer before never finished.
  writeFileSync(mark, "");
  edit("create", { file_path: "reference/a.md", description: "A" });
  expect(existsSync(lock)).toBe(false);
  expect(repo.status()).toEqual([]);

  writeFileSync(mark, "");
  writeFileSync(lock, "");
  const working = Bun.spawn(["git", "cat-file", "--batch"], { cwd: repo.dir, stdin: "pipe", stdout: "ignore" });
  await Bun.sleep(200);
  expect(() => edit("create", { file_path: "reference/b.md", description: "B" })).toThrow(GitLocked);
  expect(existsSync(lock)).toBe(true);
  working.kill();
  await working.exited;
  edit("create", { file_path: "reference/b.md", description: "B" });
  expect(existsSync(lock)).toBe(false);
});

test("reading the state of the memory takes no lock", () => {
  const { repo } = fresh();
  // The index remembers times of files; git would like to note the new one while it looks.
  utimesSync(join(repo.dir, "system/human.md"), 1_600_000_000, 1_600_000_000);
  const index = join(repo.dir, ".git", "index");
  const before = readFileSync(index);
  expect(repo.status()).toEqual([]);
  expect(readFileSync(index).equals(before)).toBe(true);
});

test("a copy elsewhere is pushed from this memory, whatever repository the environment names", () => {
  const { base, repo } = fresh();
  const [copy, other] = [join(base, "copy.git"), join(base, "other.git")];
  for (const dir of [copy, other]) git(base, ["init", "--quiet", "--bare", dir]);
  repo.run(["config", "--local", "numaru.mirror", copy]);
  process.env.GIT_DIR = other;
  try {
    expect(repo.push(20_000)).toBeUndefined();
  } finally {
    delete process.env.GIT_DIR;
  }
  expect(git(copy, ["rev-parse", "main"]).stdout.trim()).toBe(repo.head()!);
});

test("passwords are found next to their names, references to them are not", () => {
  const [word, key] = ["pass" + "word", "api" + "_key"];
  for (const text of [`${word} = "hunter2xyz"`, `"${key}": "abcdef123456"`, `DB_${word.toUpperCase()}=hunter2`, `${word}: 'two words'`, JSON.stringify({ command: `export ${word.toUpperCase()}="hunter2xyz"` }), `${word}=process.env.X||hunter2`]) {
    expect([text, secretLike(text)]).toEqual([text, true]);
    expect(secretLike(maskSecrets(text))).toBe(false);
    expect(maskSecrets(text)).not.toContain("hunter2");
  }
  for (const text of ["token = process.env.GITHUB_TOKEN", "token: process.env.X;", 'token = process.env["X"]', `${word}="$DB_PASS"`, `${word}=\${SECRET}`, `\`token=$TOKEN\``, `${word}: {{ vault.db }}`, `${word}: [masked:assignment]`, `${word} = os.environ["X"]`, `${word}: "<your own>"`, `${word}: changeme`, "MAX_TOKENS=4096000"])
    expect([text, secretLike(text)]).toEqual([text, false]);
  expect(maskSecrets(`{"${key}":"abcdef123456","b":1}`)).toBe(`{"${key}":"[masked:assignment]","b":1}`);
});
