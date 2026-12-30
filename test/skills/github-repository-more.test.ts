import { test, expect } from "bun:test";

const scripts = new URL("../../skills/github/scripts/", import.meta.url);
const { repositoryMore } = await import(new URL("repository-more.mjs", scripts).href);
const { createGitHub } = await import(new URL("wire.mjs", scripts).href);
const { parseArguments } = await import(new URL("github.mjs", scripts).href);
const { validate } = await import(new URL("schema.mjs", scripts).href);
const repo = "demo/widget";
const root = `/repos/${repo}`;
const sha = "a".repeat(40);
const details = { node_id: "R1", full_name: repo, default_branch: "main", fork: true };

function scenario(...responses: readonly unknown[]) {
  const traffic: { method: string; path: string; body: unknown }[] = [];
  const client = createGitHub({
    token: { get: async () => ({ token: "fixture-only", from: "fixture" }) },
    fetch: async (url: string, init: RequestInit) => {
      const reply = responses[traffic.length];
      traffic.push({ method: String(init.method), path: new URL(url).pathname, body: JSON.parse(String(init.body ?? "null")) });
      return reply instanceof Response ? reply : Response.json(reply ?? {});
    },
  });
  async function invoke(line: string) {
    const [group = "", verb = "", ...words] = line.split(" ");
    const spec = repositoryMore[group][verb];
    const input = parseArguments(spec, ["--repo", repo, ...words]);
    validate(spec, input);
    return spec.run(client, input);
  }
  return { invoke, traffic };
}

for (const [group, namespace] of [["branch", "heads"], ["tag", "tags"]] as const) {
  const ref = `refs/${namespace}/rc/1`;
  test(`${group} creates only a new qualified reference`, async () => {
    const f = scenario({ ref, object: { sha } });
    await f.invoke(`${group} create --name rc/1 --sha ${sha}`);
    expect(f.traffic).toEqual([{ method: "POST", path: `${root}/git/refs`, body: { ref, sha } }]);
  });
  const command = `${group} delete --name rc/1 --confirm rc/1 --match-head ${sha}`;
  test(`${group} deletion targets the verified namespace`, async () => {
    const f = scenario(details, { ref, object: { sha } }, { data: { updateRefs: { clientMutationId: null } } });
    await f.invoke(command);
    expect(f.traffic.at(-1)).toEqual({ method: "POST", path: "/graphql", body: {
      query: expect.stringContaining("updateRefs("), variables: { input: {
        repositoryId: "R1", refUpdates: [{ name: ref, beforeOid: sha, afterOid: "0".repeat(40) }],
      } },
    } });
  });
  test(`${group} refuses a moved reference`, async () => {
    const f = scenario(details, { ref, object: { sha: "b".repeat(40) } });
    await expect(f.invoke(command)).rejects.toMatchObject({ kind: "conflict" });
    expect(f.traffic.map(r => r.method)).toEqual(["GET", "GET"]);
  });
}

for (const [line, method, path, body] of [
  [`archive --confirm ${repo}`, "PATCH", root, { archived: true }],
  [`unarchive --confirm ${repo}`, "PATCH", root, { archived: false }],
  [`rename --name new --confirm ${repo}`, "PATCH", root, { name: "new" }],
  ["fork", "POST", `${root}/forks`, {}],
  ["sync --branch next --confirm next", "POST", `${root}/merge-upstream`, { branch: "next" }],
  ["star", "PUT", `/user/starred/${repo}`, null],
  ["autolink-create --prefix T- --url-template https://tracker.example/<num>", "POST", `${root}/autolinks`,
    { key_prefix: "T-", url_template: "https://tracker.example/<num>" }],
  ["autolink-delete 51 --confirm 51", "DELETE", `${root}/autolinks/51`, null],
] as const) {
  test(`repo ${line} restricts the outbound mutation`, async () => {
    const f = scenario(details, { id: 51, full_name: "demo/new" });
    await f.invoke(`repo ${line}`);
    expect(f.traffic.filter(r => r.method !== "GET")).toEqual([{ method, path, body }]);
  });
}

test("clone returns only a plan using the verified GitHub name", async () => {
  const f = scenario({ ...details, clone_url: "https://elsewhere.example" });
  expect(await f.invoke("repo clone")).toEqual({ repo, url: `https://github.com/${repo}.git`, defaultBranch: "main" });
  expect(f.traffic.map(r => r.method)).toEqual(["GET"]);
});

for (const line of ["repo archive --confirm demo/other", "repo rename --confirm demo/widget --name ../bad",
  "repo autolink-delete 3 --confirm 4", "repo autolink-create --prefix X --url-template javascript:<num>",
  `branch delete --name next --confirm other --match-head ${sha}`, `tag create --name ../main --sha ${sha}`,
  "branch create --name good --sha bad", "repo fork --visibility public",
  `repo delete-file --branch next --match-head ${sha} --message msg --path a --confirm b`,
  `repo commit-files --branch next --match-head ${sha} --message msg --confirm next --files [{"path":"../a","content":"x"}]`,
  `repo commit-files --branch next --match-head ${sha} --message msg --confirm next --files [{"path":"a","delete":true},{"path":"a","content":""}]`,
]) {
  test(`invalid target or input never reaches GitHub: ${line}`, async () => {
    const f = scenario();
    await expect(f.invoke(line)).rejects.toMatchObject({ kind: "usage" });
    expect(f.traffic).toEqual([]);
  });
}

test("a redirected repository cannot be archived", async () => {
  const f = scenario({ full_name: "demo/moved" });
  await expect(f.invoke(`repo archive --confirm ${repo}`)).rejects.toMatchObject({ kind: "conflict" });
  expect(f.traffic.map(r => r.method)).toEqual(["GET"]);
});

test("refuses default branch deletion even with confirmation", async () => {
  const f = scenario(details);
  await expect(f.invoke(`branch delete --name main --confirm main --match-head ${sha}`)).rejects.toMatchObject({ kind: "forbidden" });
  expect(f.traffic.map(r => r.method)).toEqual(["GET"]);
});

const addition = { path: "docs/a", contents: "aGk=" };
const deletion = { path: "old" };
for (const [line, additions, deletions] of [
  ["put-file --path docs/a --content hi --confirm docs/a", [addition], []],
  ["delete-file --path old --confirm old", [], [deletion]],
  ['commit-files --files [{"path":"docs/a","content":"hi"},{"path":"old","delete":true}] --confirm next', [addition], [deletion]],
] as const) {
  test(`${line} uses one head-conditional commit without retry on server error`, async () => {
    const f = scenario(new Response(null, { status: 502 }));
    await expect(f.invoke(`repo ${line} --message change --branch next --match-head ${sha}`)).rejects.toMatchObject({ kind: "server" });
    expect(f.traffic).toEqual([{ method: "POST", path: "/graphql", body: {
      query: expect.stringContaining("createCommitOnBranch("), variables: { input: {
        branch: { repositoryNameWithOwner: repo, branchName: "next" }, expectedHeadOid: sha,
        message: { headline: "change" }, fileChanges: { additions, deletions },
      } },
    } }]);
  });
}
