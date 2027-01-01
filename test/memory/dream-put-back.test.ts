// A dream that had changes put back would end the same way again on the same notes, so no automatic one starts before
// the notes have changed.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dreamRefusal } from "../../src/memory/dream.ts";
import { seeds } from "../../src/memory/prompts.ts";
import type { Repo } from "../../src/memory/repo.ts";
import { defaults } from "../../src/memory/settings.ts";
import { file, world } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());
const state = (repo: Repo) => JSON.parse(readFileSync(join(repo.runtime, "dream.json"), "utf8")) as Record<string, unknown>;
const automatic = ["idle", "shutdown", "pressure"] as const;
const held = "the last dream had changes put back, and the notes are the same since";
/** Runs one dream that writes these files, over a memory with enough conversation left for the next one. */
async function dreamed(files: Record<string, string>, meanwhile?: (repo: Repo) => void) {
  const made = world({
    work: ({ worktree }) => {
      for (const [path, text] of Object.entries(files)) writeFileSync(join(worktree, path), text);
      return {};
    },
  });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { enabled: false } });
  made.repo.init(seeds());
  const base = made.repo.head()!;
  await made.turn("one");
  await made.fake.run("dream");
  meanwhile?.(made.repo);
  await made.end();
  await made.turn("x".repeat(9000));
  const later = Date.now() + 25 * 3_600_000;
  const refusals = () => automatic.map((origin) => dreamRefusal(origin, defaults.dream, made.repo, later));
  return { ...made, base, refusals };
}
const sound = { "reference/good.md": file("Good", "text") };
const refused = { "reference/bad.md": "no header" };

test("a dream that had everything or a part put back holds automatic dreams until the notes change", async () => {
  for (const files of [refused, { ...sound, ...refused }]) {
    const { fake, repo, seen, base, refusals } = await dreamed(files);
    expect(state(repo).putBackAt).toBe(repo.head());
    expect(repo.head() === base).toBe(!("reference/good.md" in files));
    expect(refusals()).toEqual([held, held, held]);
    expect(dreamRefusal("manual", defaults.dream, repo)).toBeUndefined();
    await fake.run("dream");
    expect(seen.jobs).toHaveLength(2);
    // A commit that leaves the notes as they are is no news.
    repo.run(["commit", "--quiet", "--allow-empty", "--no-verify", "-m", "nothing"]);
    expect(refusals()).toEqual([held, held, held]);
    repo.write(() => new Map([["reference/more.md", file("More", "new")]]), "more");
    expect(refusals()).toEqual([undefined, undefined, undefined]);
    fake.dispose();
  }
});

test("a dream that lost nothing holds nothing, and neither does what came in while it ran", async () => {
  const whole = await dreamed(sound);
  expect(state(whole.repo)).not.toHaveProperty("putBackAt");
  expect(whole.refusals()).toEqual([undefined, undefined, undefined]);
  whole.fake.dispose();
  const { base, repo, refusals } = await dreamed(refused, (own) => own.write(() => new Map([["reference/new.md", file("New", "x")]]), "meanwhile"));
  expect(state(repo).putBackAt).toBe(base);
  expect(refusals()).toEqual([undefined, undefined, undefined]);
});

test("a commit that is gone or is none holds nothing", async () => {
  const { repo, refusals } = await dreamed(refused);
  for (const putBackAt of ["0".repeat(40), "HEAD", "--help", 7, null]) {
    writeFileSync(join(repo.runtime, "dream.json"), JSON.stringify({ ...state(repo), putBackAt }));
    expect(refusals()).toEqual([undefined, undefined, undefined]);
  }
});
