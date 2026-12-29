import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { graph } from "../../src/graph/index.ts";
import { libraryFolders, listGraphs, loadGraph } from "../../src/graph/library.ts";
import { skills } from "../../src/skills/index.ts";
import { text } from "../support/fake-api.ts";
import { settled, world } from "../workers/support.ts";

let it: ReturnType<typeof world>;
beforeEach(() => {
  delete process.env.NUMARU_DAG_LIBRARY;
  it = world(skills, graph);
});
afterEach(() => {
  delete process.env.NUMARU_DAG_LIBRARY;
  it.fake.dispose();
});

const nightly = {
  key: "nightly",
  name: "Nightly {{date}}",
  nodes: [
    { id: "audit", category: "quick", prompt: "TASK: audit. Write out-{{key}}.md at {{datetime}} {{other}}. STOP WHEN done" },
    { id: "verify", category: "quick", prompt: "TASK: verify out-{{key}}.md. STOP WHEN done", dependsOn: ["audit"] },
  ],
};
function put(folder: string, name: string, value: unknown) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.json`), typeof value === "string" ? value : JSON.stringify(value));
}
const call = async (args: Record<string, unknown>) => {
  const result = await it.fake.call("workflow", args);
  return { text: text(result), failed: result.isError === true, details: result.details as Record<string, unknown> };
};
const user = () => join(it.fake.home, ".numaru", "dags");

test("the key gets the time, the given ending or none, and the marks are filled in everywhere", () => {
  put(user(), "nightly", nightly);
  const at = new Date("2026-08-18T03:04:05.678Z");
  const load = (suffix?: string) => loadGraph([user()], "nightly", suffix, at).definition;
  expect(load().key).toBe("nightly-20260818-030405");
  expect(load("monday").key).toBe("nightly-monday");
  expect(load("").key).toBe("nightly");
  expect(load("monday").name).toBe("Nightly 20260818");
  expect(load("monday").nodes[0]!.prompt).toBe("TASK: audit. Write out-nightly-monday.md at 20260818-030405 {{other}}. STOP WHEN done");
  expect(load("monday").nodes[1]!.dependsOn).toEqual(["audit"]);
  // Special replacement patterns of the language must not leak into a key.
  expect(load("$&").nodes[1]!.prompt).toContain("out-nightly-$&.md");
});

test("the first folder with the name wins, and names cannot leave the folders", () => {
  const [a, b] = [join(it.fake.home, "a"), join(it.fake.home, "b")];
  put(a, "same", { ...nightly, name: "from a" });
  put(b, "same", { ...nightly, name: "from b" });
  put(b, "only", nightly);
  put(b, "not a name", nightly);
  expect(loadGraph([a, b], "same").definition.name).toBe("from a");
  expect(listGraphs([a, b, join(it.fake.home, "none")]).map((item) => [item.name, item.title])).toEqual([["same", "from a"], ["only", "Nightly {{date}}"]]);
  for (const name of ["../same", "a/same", ".hidden", "", "same.json/.."]) expect(() => loadGraph([a, b], name)).toThrow("no name of a saved graph");
  expect(() => loadGraph([a, b], "absent")).toThrow("Looked in");
  expect(libraryFolders({ listed: [a, "relative", b].join(delimiter), project: "/p", user: "/u" })).toEqual([a, b, "/p/.numaru/dags", "/u/dags"]);
});

test("a file with a wrong shape is named with its fault and never started", async () => {
  const cases: [unknown, string][] = [
    ["{", "not valid JSON"],
    [[], "must hold an object"],
    [{ name: "x", nodes: nightly.nodes }, "key"],
    [{ key: "k", name: "x", nodes: [] }, "at least one node"],
    [{ key: "k", name: "x", nodes: ["a"] }, "not an object"],
    [{ key: "k", name: "x", nodes: [{ id: "a", category: "quick" }] }, "prompt"],
    [{ key: "k", name: "x", nodes: [{ id: "a", prompt: "p", dependsOn: "b" }] }, "wrong value"],
    [{ key: "k", name: "x", nodes: [{ id: "a", prompt: "p", needs: ["b"] }] }, "unknown field"],
  ];
  for (const [value, fault] of cases) {
    put(user(), "bad", value);
    const result = await call({ action: "start", saved: "bad" });
    expect(result.failed).toBe(true);
    expect(result.text).toContain(fault);
  }
  expect((await call({ action: "library" })).text).toContain("bad: cannot be used");
  symlinkSync("/etc/hosts", join(user(), "link.json"));
  expect((await call({ action: "load", saved: "link" })).failed).toBe(true);
  expect(it.played).toHaveLength(0);
});

test("load checks without starting; start runs, and the same ending finds the same run", async () => {
  // Without the time: with it the second start is another graph as soon as a second has passed.
  put(user(), "nightly", JSON.parse(JSON.stringify(nightly).replace(" at {{datetime}}", "")));
  put(user(), "circle", { key: "k", name: "x", nodes: [{ id: "a", category: "quick", prompt: "p", dependsOn: ["b"] }, { id: "b", category: "quick", prompt: "p", dependsOn: ["a"] }] });
  expect((await call({ action: "load", saved: "circle" })).text).toContain("circle: a -> b -> a");
  const loaded = await call({ action: "load", saved: "nightly", suffix: "x" });
  expect(loaded.text).toContain("2 nodes in 2 waves");
  expect(it.played).toHaveLength(0);
  const first = await call({ action: "start", saved: "nightly", suffix: "x" });
  await settled();
  expect(first.failed).toBe(false);
  expect(it.played[0]!.said[0]).toContain("out-nightly-x.md");
  expect((await call({ action: "start", saved: "nightly", suffix: "x" })).details.run_id).toBe(first.details.run_id);
  expect((await call({ action: "start", saved: "nightly", suffix: "y" })).details.run_id).not.toBe(first.details.run_id);
  expect((await call({ action: "start", saved: "nightly", definition: nightly })).text).toContain("not both");
  expect((await call({ action: "load" })).text).toContain("needs saved");
});

test("graphs of a project count only when it is trusted; the variable goes before both", async () => {
  const listed = join(it.fake.home, "listed");
  const title = async () => /mine: (\w+), 2 nodes/.exec((await call({ action: "library" })).text)?.[1];
  put(user(), "mine", { ...nightly, name: "user" });
  put(join(it.cwd, ".numaru", "dags"), "mine", { ...nightly, name: "project" });
  put(listed, "mine", { ...nightly, name: "listed" });
  expect(await title()).toBe("user");
  it.fake.api.settings.set({ trustedWorkspaces: [it.cwd] });
  expect(await title()).toBe("project");
  process.env.NUMARU_DAG_LIBRARY = listed;
  expect(await title()).toBe("listed");
  await it.fake.run("dag", "saved");
  expect(it.fake.notes.at(-1)!.message).toContain("mine: listed");
});

test("the marks for the time stand for the start of the run, so the same ending finds it later too", async () => {
  put(user(), "nightly", nightly);
  setSystemTime(new Date("2026-08-18T23:59:59.900Z"));
  try {
    const first = await call({ action: "start", saved: "nightly", suffix: "x" });
    expect(first.failed).toBe(false);
    await settled();
    expect(it.played[0]!.said[0]).toContain("at 20260818-235959");
    setSystemTime(new Date("2026-08-19T08:00:00.000Z"));
    const again = await call({ action: "start", saved: "nightly", suffix: "x" });
    expect(again.text).toContain("nothing was started");
    expect(again.details.run_id).toBe(first.details.run_id);
    expect((await call({ action: "start", saved: "nightly" })).details.run_id).not.toBe(first.details.run_id);
    // A graph that was really changed is still told apart.
    put(user(), "nightly", { ...nightly, nodes: nightly.nodes.slice(0, 1) });
    expect((await call({ action: "start", saved: "nightly", suffix: "x" })).text).toStartWith("definition_conflict");
  } finally {
    setSystemTime();
  }
});
