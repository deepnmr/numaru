import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../../skills/github/scripts/", import.meta.url));
const { main } = await import(join(scripts, "github.mjs"));
const { createGitHub, tokenSource } = await import(join(scripts, "wire.mjs"));
const { blake2b, hsalsa20, open, seal, secretbox } = await import(join(scripts, "seal.mjs"));
const { freezeOf } = await import(join(scripts, "guard.mjs"));

type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> };
type Answer = { status?: number; body?: unknown };
let calls: Call[];
let routes: Record<string, Answer | ((call: Call) => Answer)>;
let dir: string;
const sha = "a".repeat(40);
const commit = "c".repeat(40);
beforeEach(() => {
  [calls, routes] = [[], {}];
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-github-admin-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const make = () =>
  createGitHub({
    api: "http://127.0.0.1:1/",
    token: tokenSource({ GH_TOKEN: "token-of-the-test" }),
    sleep: async () => {},
    now: () => Date.parse("2026-12-29T12:00:00Z"),
    origin: async () => "git@github.com:o/n.git",
    fetch: async (address: string, init: RequestInit) => {
      const url = new URL(address);
      const call = { method: init.method ?? "GET", path: decodeURIComponent(url.pathname), query: url.searchParams, body: init.body ? JSON.parse(String(init.body)) : {} };
      calls.push(call);
      const route = routes[`${call.method} ${call.path}`];
      const answer = typeof route === "function" ? route(call) : (route ?? { status: 404, body: { message: "Not Found" } });
      return new Response(answer.status === 204 ? null : JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
    },
  });
const ask = async (...words: string[]) => {
  const { out, err, code } = await main(words, make);
  const told = JSON.parse(out ?? err);
  return { code, told, kind: told.error?.kind };
};
const hex = (text: string) => Buffer.from(text, "hex");
const sent = (method: string, path: string) => calls.find((call) => call.method === method && call.path === path)?.body;

test("the sealed box rests on the published vectors of NaCl and of BLAKE2b, and only the key's owner opens it", () => {
  for (const text of ["", "abc", "x".repeat(300)]) expect(blake2b(Buffer.from(text), 64).toString("hex")).toBe(createHash("blake2b512").update(text).digest("hex"));
  // From "Cryptography in NaCl": the shared secret of Alice and Bob, its first key, and the box of the 131-byte message.
  const first = hsalsa20(hex("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"), Buffer.alloc(16));
  expect(first.toString("hex")).toBe("1b27556473e985d462cd51197a9a46c76009549eac6474f206c4ee0844f68389");
  const message = hex("be075fc53c81f2d5cf141316ebeb0c7b5228c52a4c62cbd44b66849b64244ffce5ecbaaf33bd751a1ac728d45e6c61296cdc3c01233561f41db66cce314adb310e3be8250c46f06dceea3a7fa1348057e2f6556ad6b1318a024a838f21af1fde048977eb48f59ffd4924ca1c60902e52f0a089bc76897040e082f937763848645e0705");
  expect(secretbox(message, hex("69696ee955b62b73cd62bda875fc73d68219e0036b7a0b37"), first).toString("hex")).toBe(
    "f3ffc7703f9400e52a7dfb4b3d3305d98e993b9f48681273c29650ba32fc76ce48332ea7164d96a4476fb8c531a1186ac0dfc17c98dce87b4da7f011ec48c97271d2c20f9b928fe2270d6fb863d51738b48eeee314a7cc8ab932164548e526ae90224368517acfeabd6bb3732bc0e9da99832b61ca01b6de56244a9e88d5f9b37973f622a43d14a6599b1f654cb45a74e355a5",
  );
  const pair = generateKeyPairSync("x25519");
  const [publicKey, secretKey] = [Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url"), Buffer.from(pair.privateKey.export({ format: "jwk" }).d!, "base64url")];
  const box = seal(Buffer.from("value of the secret"), publicKey);
  expect(box).toHaveLength(32 + 16 + 19);
  expect(String(open(box, publicKey, secretKey))).toBe("value of the secret");
  box[40] ^= 1;
  expect(open(box, publicKey, secretKey)).toBeUndefined();
});

test("a secret is taken only from a file or stdin and leaves sealed with the repository's key", async () => {
  const pair = generateKeyPairSync("x25519");
  const publicKey = Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url");
  routes["GET /repos/o/n/actions/secrets/public-key"] = { body: { key_id: "k1", key: publicKey.toString("base64") } };
  routes["PUT /repos/o/n/actions/secrets/DEPLOY_KEY"] = { status: 204 };
  writeFileSync(join(dir, "value"), "s3cret value");
  expect((await ask("secret", "set", "--name", "DEPLOY_KEY", "--value", "s3cret")).kind).toBe("usage");
  const { told, code } = await ask("secret", "set", "--name", "DEPLOY_KEY", "--input", join(dir, "value"));
  expect([code, told]).toEqual([0, { repo: "o/n", name: "DEPLOY_KEY", set: true, bytes: 12 }]);
  const body = sent("PUT", "/repos/o/n/actions/secrets/DEPLOY_KEY") as { key_id: string; encrypted_value: string };
  expect(body.key_id).toBe("k1");
  expect(JSON.stringify(calls)).not.toContain("s3cret");
  expect(String(open(Buffer.from(body.encrypted_value, "base64"), publicKey, Buffer.from(pair.privateKey.export({ format: "jwk" }).d!, "base64url")))).toBe("s3cret value");
  expect((await ask("secret", "set", "--name", "GITHUB_X", "--input", join(dir, "value"))).kind).toBe("usage");
  routes["GET /repos/o/n/environments/prod/secrets/public-key"] = routes["GET /repos/o/n/actions/secrets/public-key"]!;
  routes["PUT /repos/o/n/environments/prod/secrets/TOKEN"] = { status: 204 };
  expect((await ask("secret", "set", "--name", "TOKEN", "--input", join(dir, "value"), "--environment", "prod")).told).toMatchObject({ environment: "prod", set: true });
});

test("a repository is deleted only when its name is written out again; settings change by name", async () => {
  expect((await ask("repo", "delete", "--repo", "o/n", "--confirm", "o/other")).kind).toBe("usage");
  expect(calls).toHaveLength(0);
  routes["DELETE /repos/o/n"] = { status: 204 };
  expect((await ask("repo", "delete", "--repo", "o/n", "--confirm", "o/n")).told).toEqual({ repo: "o/n", deleted: true });
  routes["PATCH /repos/o/n"] = (call) => ({ body: { full_name: "o/n", ...call.body } });
  routes["PUT /repos/o/n/topics"] = (call) => ({ body: { names: call.body.names } });
  const { told } = await ask("repo", "edit", "--description", "Tools", "--deny-merge", "merge", "--allow-merge", "squash", "--delete-branch", "--topics", "cli,agents");
  expect(sent("PATCH", "/repos/o/n")).toEqual({ description: "Tools", allow_merge_commit: false, allow_squash_merge: true, delete_branch_on_merge: true });
  expect(told.topics).toEqual(["cli", "agents"]);
  expect((await ask("repo", "edit", "--allow-merge", "octopus")).kind).toBe("usage");
  expect((await ask("repo", "edit")).told.error.message).toContain("nothing to change");
});

test("pictures go to one commit outside every branch, and only pictures within the limits", async () => {
  const png = Buffer.concat([hex("89504e470d0a1a0a"), Buffer.alloc(30)]);
  writeFileSync(join(dir, "after.png"), png);
  writeFileSync(join(dir, "notes.png"), "not a picture");
  writeFileSync(join(dir, "big.gif"), Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(10 * 1024 * 1024)]));
  expect((await ask("pr", "attach", "7", "--file", join(dir, "notes.png"))).told.error.message).toContain("no picture");
  expect((await ask("pr", "attach", "7", "--file", join(dir, "big.gif"))).told.error.message).toContain("more than 10 MiB");
  expect((await ask("pr", "attach", "7", ...Array.from({ length: 11 }, () => ["--file", join(dir, "after.png")]).flat())).told.error.message).toContain("at most 10");
  expect((await ask("pr", "attach", "7", "--file", join(dir, "after.png"), "--ref", "refs/heads/evidence")).kind).toBe("usage");
  expect(calls).toHaveLength(0);
  routes["POST /repos/o/n/git/blobs"] = { body: { sha: "b".repeat(40) } };
  routes["POST /repos/o/n/git/trees"] = { body: { sha: "t".repeat(40) } };
  routes["POST /repos/o/n/git/commits"] = { body: { sha: commit } };
  routes["POST /repos/o/n/git/refs"] = { body: {} };
  routes["GET /repos/o/n/pulls/7"] = { body: { body: "What changed." } };
  routes["PATCH /repos/o/n/pulls/7"] = { body: {} };
  const first = await ask("pr", "attach", "7", "--file", join(dir, "after.png"), "--alt", "after: the dialog keeps focus", "--append-to-body");
  const path = `pr-7/${createHash("sha256").update(png).digest("hex").slice(0, 32)}.png`;
  expect(first.told).toMatchObject({ ref: "refs/pr-assets/7", commit, urls: [`https://github.com/o/n/raw/${commit}/${path}`], appended: true });
  expect(sent("POST", "/repos/o/n/git/commits")).toEqual({ message: "Pictures for #7", tree: "t".repeat(40), parents: [] });
  expect(sent("POST", "/repos/o/n/git/refs")).toEqual({ ref: "refs/pr-assets/7", sha: commit });
  expect(sent("PATCH", "/repos/o/n/pulls/7")).toEqual({ body: `What changed.\n\n![after: the dialog keeps focus](https://github.com/o/n/raw/${commit}/${path})` });
  calls = [];
  routes["GET /repos/o/n/git/ref/pr-assets/7"] = { body: { object: { sha: "p".repeat(40) } } };
  routes[`GET /repos/o/n/git/commits/${"p".repeat(40)}`] = { body: { tree: { sha: "r".repeat(40) } } };
  routes["PATCH /repos/o/n/git/refs/pr-assets/7"] = { body: {} };
  await ask("pr", "attach", "7", "--file", join(dir, "after.png"));
  expect(sent("POST", "/repos/o/n/git/trees")).toMatchObject({ base_tree: "r".repeat(40) });
  expect(sent("PATCH", "/repos/o/n/git/refs/pr-assets/7")).toEqual({ sha: commit, force: false });
  expect(calls.some((call) => call.path.includes("/pulls/7"))).toBe(false);
});

test("a frozen repository refuses a merge and a place in the queue, unless the reason to pass is posted", async () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  expect(freezeOf("{", now)!.reason).toContain("no JSON");
  expect(freezeOf('{"expires": "2026-12-01T00:00:00Z"}', now)).toBeNull();
  expect(freezeOf('{"allow": [3, "4"], "owner": "ana"}', now)).toEqual({ allow: [3], owner: "ana", reason: null, until: null });
  routes["GET /repos/o/n/actions/variables/MERGE_FREEZE"] = { body: { value: '{"owner": "ana", "reason": "release week", "allow": [9]}' } };
  routes[`GET /repos/o/n/commits/${sha}/status`] = { body: { statuses: [] } };
  const refused = await ask("pr", "merge", "3", "--match-head", sha);
  expect([refused.kind, refused.told.error.message]).toEqual(["forbidden", "o/n is frozen by ana (release week); allowed: #9"]);
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  routes["GET /repos/o/n/pulls/3"] = { body: { head: { sha } } };
  expect((await ask("pr", "guard", "3")).told).toMatchObject({ ok: false, fixForward: false });
  routes["GET /user"] = { body: { login: "lee" } };
  routes["POST /repos/o/n/issues/3/comments"] = { body: {} };
  routes["POST /graphql"] = (call) => ({ body: { data: /enqueue/.test(String(call.body.query)) ? { enqueuePullRequest: { mergeQueueEntry: { position: 2, state: "QUEUED" } } } : { repository: { pullRequest: { id: "PR", isInMergeQueue: false } } } } });
  for (const blank of [" ", "\n\t"]) expect((await ask("pr", "queue", "3", "--match-head", sha, "--override-guard", blank)).kind).toBe("forbidden");
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  const queued = await ask("pr", "queue", "3", "--match-head", sha, "--override-guard", "hotfix for the outage");
  expect(queued.told).toMatchObject({ queued: true, position: 2, guardPassed: ["o/n is frozen by ana (release week); allowed: #9"] });
  expect(String(sent("POST", "/repos/o/n/issues/3/comments")!.body)).toStartWith("Merged past the merge guard by @lee: hotfix for the outage");
  expect(calls.filter((call) => call.path === "/graphql").at(-1)!.body.variables).toEqual({ id: "PR", head: sha });
  routes["GET /repos/o/n/actions/variables/MERGE_FREEZE"] = { status: 404, body: { message: "Not Found" } };
  routes[`GET /repos/o/n/commits/${sha}/status`] = { body: { statuses: [{ context: "merge-guard", state: "failure", description: "main is red" }] } };
  expect((await ask("pr", "guard", "3")).told).toMatchObject({ ok: false, refusals: ["the merge-guard status says failure: main is red"] });
  expect((await ask("pr", "dequeue", "3")).told).toMatchObject({ queued: false, note: "it was not in the queue" });
});

test("labels, releases, rules and searches ask the right places", async () => {
  expect((await ask("label", "create", "--name", "bug", "--color", "red")).kind).toBe("usage");
  routes["POST /repos/o/n/labels"] = (call) => ({ body: call.body });
  expect((await ask("label", "create", "--name", "bug", "--color", "d73a4a")).told).toEqual({ name: "bug", color: "d73a4a" });
  routes["GET /repos/o/n/releases/latest"] = { body: { id: 1, tag_name: "v2", assets: [] } };
  expect((await ask("release", "view", "latest")).told).toMatchObject({ tag: "v2" });
  expect((await ask("ruleset", "create", "--definition", '{"name": "x"}')).kind).toBe("usage");
  routes["GET /search/repositories"] = (call) => ({ body: { total_count: 1, items: [{ full_name: call.query.get("q") }] } });
  expect((await ask("search", "repos", "--query", "topic:agents", "--limit", "5")).told).toMatchObject({ total: 1, items: [{ repo: "topic:agents" }], truncated: false });
  routes["PATCH /repos/o/n/actions/variables/MODE"] = { status: 404, body: { message: "Not Found" } };
  routes["POST /repos/o/n/actions/variables"] = { status: 201, body: {} };
  expect((await ask("variable", "set", "--name", "MODE", "--value", "fast")).told).toEqual({ repo: "o/n", name: "MODE", value: "fast" });
  expect(sent("POST", "/repos/o/n/actions/variables")).toEqual({ name: "MODE", value: "fast" });
});
