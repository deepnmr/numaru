import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const scripts = fileURLToPath(new URL("../../skills/github/scripts/", import.meta.url));
const { createClient, client, surface } = await import(join(scripts, "sdk.mjs"));
const { commands, main } = await import(join(scripts, "github.mjs"));
const { createMcp } = await import(join(scripts, "mcp.mjs"));
const { createGitHub } = await import(join(scripts, "wire.mjs"));
const repo = "example/fixture";
const marker = "fixture-credential-not-for-output";
type Call = { path: string; method: string; query?: string; variables?: Record<string, unknown> };
function fixture(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const deps = {
    token: async () => marker,
    origin: async () => repo,
    sleep: async () => {},
    fetch: async (url: string, request: RequestInit) => {
      const call = { path: new URL(url).pathname, method: request.method, ...JSON.parse(String(request.body ?? "{}")) };
      calls.push(call);
      const value = answer(call);
      if (value instanceof Response) return value;
      return Response.json(call.query ? { data: value } : value);
    },
  };
  const dispatch = createMcp(deps);
  return {
    calls,
    sdk: createClient(deps),
    writer: createClient({ ...deps, readOnly: false }),
    cli: (...args: string[]) => main(args, () => createGitHub({ ...deps, token: { get: async () => ({ token: marker, from: "fixture" }) } })),
    rpc: (method: string, params = {}) => dispatch({ jsonrpc: "2.0", method, id: 42, params }),
  };
}

test("35 groups share schemas; the default client and MCP omit all writers", async () => {
  const { rpc, writer, calls } = fixture(() => ({}));
  const groups = "alert api attestation auth branch branchProtection cache check codespace comment commit deployment discussion gist gpgKey issue label milestone notification org pr project release repo ruleset run search secret sshKey status tag user variable webhook workflow".split(" ");
  expect(Object.keys(surface.ops).sort()).toEqual(groups);
  expect(Object.keys(client).sort()).toEqual(groups);
  expect(Object.keys(commands)).toHaveLength(35);
  expect(Object.values(commands).flatMap((ops) => Object.keys(ops as object))).toHaveLength(223);
  expect(Object.keys(commands.project)).toHaveLength(19);
  const { tools } = (await rpc("tools/list")).result;
  const expected: string[] = [];
  let total = 0;
  for (const group of groups) for (const name of Object.keys(surface.ops[group])) {
    total++;
    const spec = surface.ops[group][name];
    expect(typeof writer[group][name]).toBe("function");
    expect(typeof client[group][name] === "function").toBe(spec.readOnly);
    if (spec.readOnly && !(group === "api" && name !== "rate")) expected.push(`github_${group}_${name}`);
  }
  expect(total).toBe(212);
  expect(surface.ops.release.upload).toBeUndefined();
  expect(surface.ops.release.download).toBeUndefined();
  expect(surface.ops.run.download).toBeUndefined();
  expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual(expected.sort());
  expect(tools).toHaveLength(113);
  expect(tools.filter((tool: { name: string }) => tool.name === "github_pr_checkout")).toHaveLength(1);
  expect(tools.find((t: { name: string }) => t.name === "github_project_view").inputSchema).toEqual(surface.ops.project.view.input.json);
  expect(calls).toHaveLength(0);
});

function projectPage({ query = "", variables }: Call) {
  // Only direct project selections count, not repositoryOwner.id or nodes.id.
  const selection = query.match(/\bprojectV2\s*\([^)]*\)\s*\{([^{}]*)/)?.[1] ?? "";
  const key = selection.match(/\b(items|fields)\s*\(/)?.[1];
  if (!key) return { repositoryOwner: { id: "O", projectV2: null } };
  const first = variables?.cursor === null;
  const node = key === "fields"
    ? { id: first ? "F1" : "F2", name: first ? "Notes" : "Team", dataType: "TEXT" }
    : { id: first ? "I1" : "I2", type: "DRAFT_ISSUE", isArchived: false, content: null, fieldValues: { nodes: [], pageInfo: { hasNextPage: false } } };
  const pageInfo = { hasNextPage: true, endCursor: first ? "A" : "B" };
  const projectV2 = { id: /\bid\b/.test(selection) ? "P" : undefined, [key]: { nodes: [node], pageInfo } };
  return { repositoryOwner: { id: "O", projectV2 } };
}

for (const [command, method, ids] of [["field-list", "fieldList", ["F1", "F2"]], ["item-list", "itemList", ["I1", "I2"]]] as const) {
  for (const transport of ["CLI", "SDK", "MCP"] as const) {
    test(`${transport} paginates project ${command} with only selected GraphQL fields`, async () => {
      const { sdk, cli, rpc, calls } = fixture(projectPage);
      const args = { owner: "fixture", number: 4, limit: 2 };
      let result: unknown;
      if (transport === "CLI") {
        const response = await cli("project", command, "4", "--owner", "fixture", "--limit", "2");
        expect(response.code, response.err).toBe(0);
        result = JSON.parse(response.out);
      } else if (transport === "MCP") {
        const response = await rpc("tools/call", { name: `github_project_${method}`, arguments: args });
        result = JSON.parse(response.result.content[0].text);
      } else {
        result = await sdk.project[method](args);
      }
      expect(result).toMatchObject({ items: ids.map(id => ({ id })), truncated: true });
      expect(calls.map(call => call.variables)).toEqual([
        { login: "fixture", number: 4, cursor: null, size: 2 },
        { login: "fixture", number: 4, cursor: "A", size: 1 },
      ]);
      expect(calls[0]?.query).not.toContain("fixture");
    });
  }
}

test("project mutations require opt-in, exact delete title and exclusive field values; no write retries", async () => {
  const { writer, calls } = fixture(({ query }) => query?.startsWith("mutation") ? Response.json({ message: marker }, { status: 429, headers: { "retry-after": "1" } }) : { repositoryOwner: { id: "O", projectV2: { id: "P", title: "Roadmap" } } });
  const target = { owner: "org", number: 5 };
  await expect(writer.project.delete({ ...target, confirm: "wrong" })).rejects.toMatchObject({ kind: "usage" });
  const edit = { ...target, id: "I", fieldId: "F", text: "quoted }" };
  await expect(writer.project.itemEdit({ ...edit, clear: true })).rejects.toMatchObject({ kind: "usage" });
  await expect(writer.project.itemEdit(edit)).rejects.toMatchObject({ kind: "rate_limited" });
  const writes = calls.filter((c) => c.query?.startsWith("mutation"));
  expect(writes).toHaveLength(1);
  expect(writes[0]?.variables?.input).toEqual({ projectId: "P", fieldId: "F", itemId: "I", value: { text: edit.text } });
  expect(writes[0]?.query).not.toContain(edit.text);
});

test("forbidden and malformed calls stop before transport, including raw and file escape hatches", async () => {
  const { writer, sdk, rpc, cli, calls } = fixture(() => ({}));
  for (const words of [["repo", "edit", "--visibility", "public"], ["ruleset", "delete", "9"], ["api", "rest", "user", "--method", "PATCH"], ["variable", "delete", "--name", "MERGE_FREEZE"], ["secret", "delete", "--name", "../../hooks/1"], ["branch-protection", "set"], ["project", "edit", "3", "--owner", "me", "--visibility", "public"]]) expect((await cli(...words)).code).toBe(2);
  for (const name of ["github_api_rest", "github_api_graphql", "github_project_delete", "github_pr_enqueue", "github_repo_edit", "constructor"]) expect((await rpc("tools/call", { name })).error.code).toBe(-32602);
  expect((await rpc("tools/call", { name: "github_run_logs", arguments: { job: 4, output: "not-allowed" } })).result.isError).toBe(true);
  expect(writer.secret.set).toBeUndefined();
  expect(writer.ruleset.create).toBeUndefined();
  await expect(sdk.api.graphql({ query: "# heading\n mutation { unsafe }" })).rejects.toMatchObject({ kind: "usage" });
  await expect(sdk.project.view({ number: "4", owner: "me" })).rejects.toMatchObject({ kind: "usage" });
  await expect(writer.pr.merge({ repo, number: 1 })).rejects.toMatchObject({ kind: "usage" });
  expect(calls).toHaveLength(0);
});

test("sensitive results, diagnostics and job logs are sanitized before returning or clipping", async () => {
  const { cli, sdk, rpc } = fixture(({ path }) => {
    if (path.endsWith("/jobs/3")) return { id: 3, name: "job", steps: [] };
    if (path.endsWith("/logs")) return new Response(`PASSWORD=other-fixture\nBearer ${marker}\nfinal`);
    if (path.endsWith("/hooks")) return [{ id: 1, config: { url: marker, secret: "other-fixture" } }];
    return { state: "open", secret: "other-fixture", message: marker };
  });
  const results = [await sdk.alert.view({ repo, number: 7, kind: "secret-scanning" }), await sdk.webhook.list({ repo }), await cli("run", "logs", "--job", "3"), await rpc("tools/call", { name: "github_user_view" }), await cli("pr", "view", marker)];
  expect(JSON.stringify(results)).not.toContain(marker);
  expect(JSON.stringify(results)).not.toContain("other-fixture");
  expect(JSON.parse(results[2].out).items[0].lines).toContain("final");
});

test("read groups encode segments, handle wrapped REST lists and bind discussion numbers", async () => {
  const { sdk, calls } = fixture(({ path }) => path === "/graphql" ? { repository: { discussion: { title: "topic" } } } : path.endsWith("workflows") ? { workflows: [{ id: 2 }, { id: 3 }] } : []);
  expect(await sdk.workflow.list({ repo, limit: 1 })).toEqual({ items: [{ id: 2 }], truncated: true });
  await sdk.branchProtection.view({ repo, branch: "feature/demo" });
  expect(calls[1]?.path).toBe("/repos/example/fixture/branches/feature%2Fdemo/protection");
  expect(await sdk.discussion.view({ repo, number: 8 })).toEqual({ title: "topic" });
  expect(calls[2]?.variables).toEqual({ owner: "example", name: "fixture", number: 8 });
});
