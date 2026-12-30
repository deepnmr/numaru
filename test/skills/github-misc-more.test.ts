import { expect, test } from "bun:test";

const script = (file: string) => import(`../../skills/github/scripts/${file}.mjs`);
const { miscMore } = await script("misc-more");
const { validate } = await script("schema");
const { createGitHub } = await script("wire");
const repo = "garden/demo";
const id = "abc123";
const name = "green-space";

function setup(response: Response = Response.json({ id, files: { note: { content: "omit" } }, git_pull_url: "omit", connection: "omit" })) {
  const calls: unknown[] = [];
  const gh = createGitHub({
    api: "https://api.github.com/",
    token: { get: async () => ({ token: "fixture-only" }) },
    fetch: async (url: string, init: RequestInit) => {
      calls.push([init.method, url, init.body ? JSON.parse(String(init.body)) : undefined]);
      return response.clone();
    },
  });
  return {
    calls,
    async invoke(operation: string, args: object) {
      const [group = "", verb = ""] = operation.split(".");
      const command = miscMore[group][verb];
      validate(command, args);
      return await command.run(gh, args);
    },
  };
}

test("only metadata lookup and clone planning are read-only", () => {
  const reads: string[] = [];
  for (const group of Object.keys(miscMore)) {
    for (const [verb, command] of Object.entries<{ readOnly: boolean }>(miscMore[group])) {
      expect(typeof command.readOnly).toBe("boolean");
      if (command.readOnly) reads.push(`${group}.${verb}`);
    }
  }
  expect(reads.sort()).toEqual(["gist.clone", "variable.get"]);
  expect(miscMore.codespace.create).toBeUndefined();
});

for (const [op, args, method, path, body] of [
  ["comment.delete", { repo, number: 10, confirm: 10 }, "DELETE", `repos/${repo}/issues/comments/10`],
  ["cache.delete", { repo, number: 18, confirm: 18 }, "DELETE", `repos/${repo}/actions/caches/18`],
  ["gist.create", { filename: "note", body: "hello" }, "POST", "gists", { public: false, files: { note: { content: "hello" } } }],
  ["gist.edit", { id, description: "short" }, "PATCH", `gists/${id}`, { description: "short" }],
  ["gist.edit", { id, filename: "note", body: "new" }, "PATCH", `gists/${id}`, { files: { note: { content: "new" } } }],
  ["gist.rename", { id, from: "note", to: "readme" }, "PATCH", `gists/${id}`, { files: { note: { filename: "readme" } } }],
  ["gist.delete", { id, confirm: id }, "DELETE", `gists/${id}`],
  ["gist.clone", { id }, "GET", `gists/${id}`],
  ["codespace.edit", { name, displayName: "Demo" }, "PATCH", `user/codespaces/${name}`, { display_name: "Demo" }],
  ["codespace.stop", { name }, "POST", `user/codespaces/${name}/stop`],
  ["codespace.delete", { name, confirm: name }, "DELETE", `user/codespaces/${name}`],
] as const) {
  test(`${op} uses a single scoped request (${Object.keys(args)})`, async () => {
    const f = setup();
    const result = await f.invoke(op, args);
    expect(f.calls).toEqual([[method, `https://api.github.com/${path}`, body]]);
    expect(JSON.stringify(result)).not.toContain("omit");
    if (op === "gist.clone") expect(result).toEqual({ id, cloneUrl: `https://gist.github.com/${id}.git` });
  });
}

for (const [environment, scope] of [[undefined, "actions"], ["qa/east 1", "environments/qa%2Feast%201"]] as const) {
  test(`variable.get selects metadata only in ${scope}`, async () => {
    const f = setup(Response.json({ name: "COLOR", value: "omit", updated_at: "2026-01-01", extra: "omit" }));
    const args = { repo, name: "COLOR", ...(environment ? { environment } : {}) };
    const result = await f.invoke("variable.get", args);
    expect(JSON.parse(JSON.stringify(result))).toEqual({ ...args, updated: "2026-01-01" });
    expect(f.calls).toEqual([["GET", `https://api.github.com/repos/${repo}/${scope}/variables/COLOR`, undefined]]);
  });
}

test("variable errors retain classification but not server prose", async () => {
  const f = setup(Response.json({ message: "omit" }, { status: 404 }));
  await expect(f.invoke("variable.get", { repo, name: "COLOR" })).rejects.toMatchObject({
    kind: "not_found", message: "variable metadata unavailable", hint: "",
  });
});

test("a failed write is never repeated", async () => {
  const f = setup(new Response(null, { status: 503 }));
  await expect(f.invoke("codespace.stop", { name })).rejects.toMatchObject({ kind: "server" });
  expect(f.calls).toHaveLength(1);
});

for (const [op, args] of [
  ["comment.delete", { repo, number: 3, confirm: 4 }],
  ["cache.delete", { repo, number: 1, confirm: 0 }],
  ["cache.delete", { repo, key: "all" }],
  ["gist.delete", { id, confirm: "other" }],
  ["gist.clone", { id: "../user" }],
  ["gist.create", { filename: "a", body: "b", public: true }],
  ["gist.create", { filename: "a", body: "Bearer placeholder" }],
  ["gist.edit", { id }],
  ["gist.edit", { id, filename: "note" }],
  ["gist.rename", { id, from: "a", to: "../b" }],
  ["variable.get", { repo, name: "merge_freeze" }],
  ["variable.get", { repo, name: "A/B" }],
  ["variable.get", { repo, name: "A", environment: ".." }],
  ["codespace.delete", { name, confirm: "other" }],
  ["codespace.stop", { name: "other/start?" }],
  ["codespace.edit", { name, displayName: "Demo", machine: "large" }],
] as const) {
  test(`${op} rejects unsafe input before transport (${Object.keys(args)})`, async () => {
    const f = setup();
    await expect(f.invoke(op, args)).rejects.toMatchObject({ kind: "usage" });
    expect(f.calls).toHaveLength(0);
  });
}
