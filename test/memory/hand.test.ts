import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expiresAt, parseFile } from "../../src/memory/files.ts";
import { seeds } from "../../src/memory/prompts.ts";
import { text } from "../support/fake-api.ts";
import { file, world } from "./support.ts";

let made: ReturnType<typeof world>;
afterEach(() => made?.fake.dispose());
const say = async (name: string, args = "") => {
  const from = made.fake.notes.length;
  await made.fake.run(name, args);
  return made.fake.notes.slice(from).map((note) => note.message).join("\n");
};

test("/memfs adopt commits what was changed by hand, under the same screens, and leaves a refused change as it was", async () => {
  made = world();
  const { fake, repo } = made;
  repo.init(seeds());
  expect(await say("memfs", "adopt")).toBe("Nothing is uncommitted.");
  writeFileSync(join(repo.dir, "reference", "deploy.md"), file("Deploys", "Tuesdays"));
  writeFileSync(join(repo.dir, "system", "human.md"), `${readFileSync(join(repo.dir, "system", "human.md"), "utf8")}\n- likes tea`);
  const blocked = await fake.call("memory", { op: "create", file_path: "reference/x.md", description: "X", reason: "why" });
  expect(text(blocked)).toContain("/memfs adopt");
  expect(await say("memfs", "adopt")).toMatch(/^Committed [0-9a-f]{7}: reference\/deploy\.md, system\/human\.md\. The memory can be written again\.$/);
  expect(repo.log("HEAD", ["-1"])[0]).toMatchObject({ subject: "chore(memory): adopt external edit", trailers: { "Numaru-Writer": "external", "Numaru-External-Paths": "reference/deploy.md, system/human.md", "Numaru-Adopted-By": "session-1" } });
  expect(repo.status()).toEqual([]);
  expect((await fake.call("memory", { op: "create", file_path: "reference/x.md", description: "X", reason: "why" })).isError).toBeUndefined();

  const head = repo.head();
  writeFileSync(join(repo.dir, "reference", "key.md"), file("Key", ["gh", "p_", "a".repeat(36)].join("")));
  expect(await say("memfs", "adopt")).toContain("were not taken over and stay as they are: reference/key.md holds something that looks like a secret");
  writeFileSync(join(repo.dir, "reference", "key.md"), "no header");
  expect(await say("memfs", "adopt")).toContain("needs front matter");
  expect([repo.head(), repo.status(), repo.run(["diff", "--cached", "--name-only"]).stdout]).toEqual([head, ["?? reference/key.md"], ""]);
  expect(existsSync(join(repo.dir, "reference", "key.md"))).toBe(true);
});

test("a change of this program that was cut off is taken back, not adopted", async () => {
  made = world();
  const { repo } = made;
  repo.init(seeds());
  const half = file("Half", "half");
  writeFileSync(join(repo.dir, "reference", "half.md"), half);
  writeFileSync(join(repo.runtime, "pending-write.json"), JSON.stringify({ files: { "reference/half.md": new Bun.CryptoHasher("sha256").update(half).digest("hex") } }));
  expect(await say("memfs", "adopt")).toBe("Nothing is uncommitted.");
  expect(existsSync(join(repo.dir, "reference", "half.md"))).toBe(false);
});

test("a memory file that changed since this session read it is not overwritten", async () => {
  made = world();
  const { fake, repo } = made;
  repo.init(seeds());
  const path = join(repo.dir, "system", "human.md");
  const read = async (id: string) => {
    await fake.fire("tool_call", { toolName: "read", toolCallId: id, input: { path } });
    await fake.fire("tool_result", { toolName: "read", toolCallId: id, content: [{ type: "text", text: "shown" }], isError: false });
  };
  const insert = async (line: string) => text(await fake.call("memory", { op: "insert", file_path: "system/human.md", insert_line: 1, insert_text: line, reason: "why" }));
  await read("1");
  // Another session changes the file meanwhile.
  repo.write(() => new Map([["system/human.md", `${readFileSync(path, "utf8")}\n- from elsewhere`]]), "elsewhere");
  expect(await insert("- mine")).toMatch(/^system\/human\.md changed since your read \(expected [0-9a-f]{12}, now [0-9a-f]{12}\)\. Read it again and retry\.$/);
  expect(readFileSync(path, "utf8")).not.toContain("- mine");
  await read("2");
  expect(await insert("- mine")).toStartWith("Committed");
  // What it wrote itself it knows.
  expect(await insert("- mine too")).toStartWith("Committed");
  // A file it never read is written as before.
  expect(text(await fake.call("memory", { op: "insert", file_path: "system/boundaries.md", insert_line: 1, insert_text: "- x", reason: "why" }))).toStartWith("Committed");
  expect(text(await fake.call("memory", { op: "read", name: "reference/self/observations" }))).toContain("Journal");
  repo.write(() => new Map([["reference/self/observations.md", file("Journal", "changed")]]), "elsewhere");
  expect(text(await fake.call("memory", { op: "str_replace", file_path: "reference/self/observations.md", old_string: "changed", new_string: "x", reason: "why" }))).toContain("changed since your read");
});

test("a file of system/ leaves the prompt when it expires; one that expires during the session stays and is announced once", async () => {
  made = world();
  const { fake, repo } = made;
  repo.init(seeds());
  const soon = new Date(Date.now() + 1500).toISOString();
  repo.write(
    () =>
      new Map([
        ["system/old.md", `---\ndescription: Old\nexpires: 2020-01-01\n---\nOLD-RULE`],
        ["system/soon.md", `---\ndescription: Soon\nexpires: "${soon}"\n---\nSOON-RULE`],
        ["system/zone.md", `---\ndescription: Zone\nexpires: 2020-01-01T10:00\n---\nNO-ZONE-RULE`],
      ]),
    "seed",
  );
  const ask = async () => {
    const results = await fake.fire("before_agent_start", { prompt: "zzz", systemPrompt: "BASE" });
    return { prompt: results.findLast((item) => item?.systemPrompt)!.systemPrompt!, notice: results.findLast((item) => item?.message)?.message?.content ?? "" };
  };
  const first = await ask();
  expect(first.prompt).not.toContain("OLD-RULE");
  expect(first.prompt).toContain("SOON-RULE");
  expect(first.prompt).toContain("NO-ZONE-RULE");
  await Bun.sleep(1600);
  const second = await ask();
  expect(second.prompt).toBe(first.prompt);
  expect(second.notice).toContain("- Expired since this prompt was pinned (no longer true): system/soon.md.");
  expect((await ask()).notice).not.toContain("Expired");
  await fake.run("recompile");
  expect((await ask()).prompt).not.toContain("SOON-RULE");
});

test("an expiry needs a day, or a time with its zone", () => {
  const at = (value: string) => expiresAt(parseFile(`---\ndescription: x\nexpires: ${value}\n---\n`).header);
  expect(at("2026-10-28")).toBe(Date.parse("2026-10-28T00:00:00Z"));
  expect(at('"2026-10-27T15:33:00+09:00"')).toBe(Date.parse("2026-10-27T06:33:00Z"));
  expect(at("2026-10-27T06:33Z")).toBe(Date.parse("2026-10-27T06:33:00Z"));
  for (const bad of ["2026-10-27T06:33", "2026-02-30", "next week", "2026-1-5"]) expect(at(bad)).toBeUndefined();
});
