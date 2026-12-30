import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const load = (name: string) => import(fileURLToPath(new URL(`../../skills/github/scripts/${name}.mjs`, import.meta.url)));
const { assets } = await load("assets");
const { parseArguments } = await load("github");
const { validate } = await load("schema");
const { createGitHub } = await load("wire");
const repo = "example/tools";

async function invoke(gh: unknown, words: string, ...extra: string[]) {
  const [group = "", name = "", ...args] = words.split(" ");
  const command = assets[group][name];
  const input = parseArguments(command, [...args, "--repo", repo, ...extra]);
  validate(command, input);
  return command.run(gh, input);
}

for (const [words, method, path, body] of [
  ["release edit 12 --title Patch --publish --stable", "PATCH", "releases/12", { name: "Patch", draft: false, prerelease: false }],
  ["release notes --tag v2 --previous-tag v1 --target main", "POST", "releases/generate-notes", { tag_name: "v2", previous_tag_name: "v1", target_commitish: "main" }],
  ["release delete 12 --confirm 12", "DELETE", "releases/12", null],
  ["release delete-asset 34 --confirm 34", "DELETE", "releases/assets/34", null],
  ["run delete 56 --confirm 56", "DELETE", "actions/runs/56", null],
] as const) {
  test(`${words} targets just the selected resource`, async () => {
    const calls: unknown[] = [];
    const gh = createGitHub({
      api: "https://fixture.invalid/", token: { get: async () => ({ token: "fixture" }) },
      fetch: async (url: string, init: RequestInit) => {
        calls.push([init.method, new URL(url).pathname, JSON.parse(String(init.body ?? "null"))]);
        return Response.json({ id: 12, name: "Patch", body: "Generated" });
      },
    });
    const result = await invoke(gh, words);
    expect(calls).toEqual([[method, `/repos/${repo}/${path}`, body]]);
    if (method === "POST") expect(result).toMatchObject({ name: "Patch", body: "Generated" });
  });
}

for (const words of ["release delete 3 --confirm 4", "release delete-asset 5 --confirm 6", "run delete 7 --confirm 8", "release edit 9", "release edit 9 --draft --publish"]) {
  test(`${words} fails before contacting GitHub`, async () => {
    await expect(invoke({}, words)).rejects.toMatchObject({ kind: "usage" });
  });
}

const bytes = new Uint8Array([0, 255, 128, 10]);
test("binary transfers use API credentials only on the first hop, never replace files or replay redirected uploads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "github-assets-"));
  const output = join(dir, "archive.zip");
  const storageAuth: (string | null)[] = [];
  const storage = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    storageAuth.push(request.headers.get("authorization"));
    return new Response(bytes);
  } });
  const calls: unknown[] = [];
  const api = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    calls.push([request.method, url.pathname, request.headers.get("authorization")]);
    if (request.method === "POST" && url.searchParams.get("name") === "a & b.zip") {
      return Response.json({ id: 42, size: (await request.arrayBuffer()).byteLength });
    }
    return Response.redirect(new URL("/signed?private=hidden", storage.url), 307);
  } });
  const env = { GH_TOKEN: process.env.GH_TOKEN, NUMARU_GITHUB_API: process.env.NUMARU_GITHUB_API };
  try {
    process.env.GH_TOKEN = "fixture";
    process.env.NUMARU_GITHUB_API = api.url.href;
    const gh = createGitHub();
    const result = await invoke(gh, "run download 56", "--output", output);
    expect(JSON.stringify(result)).not.toContain("signed");
    expect(new Uint8Array(await readFile(output))).toEqual(bytes);
    await writeFile(output, "keep");
    await expect(invoke(gh, "release download 34", "--output", output)).rejects.toMatchObject({ kind: "conflict" });
    expect(await readFile(output, "utf8")).toBe("keep");
    await expect(invoke(gh, "release upload 12", "--file", output)).rejects.toMatchObject({ kind: "moved" });
    expect(await invoke(gh, "release upload 12", "--file", output, "--name", "a & b.zip")).toMatchObject({ id: 42, size: 4 });
    expect(calls).toEqual([
      ["GET", "/repos/example/tools/actions/artifacts/56/zip", "Bearer fixture"],
      ["GET", "/repos/example/tools/releases/assets/34", "Bearer fixture"],
      ["POST", "/repos/example/tools/releases/12/assets", "Bearer fixture"],
      ["POST", "/repos/example/tools/releases/12/assets", "Bearer fixture"],
    ]);
    expect(storageAuth).toEqual([null, null]);
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    api.stop(true);
    storage.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});
