import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const load = (name: string) => import(fileURLToPath(new URL(`../../skills/github/scripts/${name}.mjs`, import.meta.url)));
const { reviewMore } = await load("review-more");
const { parseArguments } = await load("github");
const { validate } = await load("schema");
const { createGitHub } = await load("wire");
const sha = "b".repeat(40);
const repo = "sample/tools";
const marker = "fixture-marker-only";

function fixture(...answers: readonly unknown[]) {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const gh = createGitHub({
    token: { get: async () => ({ token: marker, from: "fixture" }) },
    fetch: async (url: string, init: RequestInit) => {
      const answer = answers[requests.length];
      requests.push({ method: String(init.method), path: new URL(url).pathname, body: JSON.parse(String(init.body ?? "null")) });
      return answer instanceof Response ? answer : Response.json(answer ?? {});
    },
  });
  return { requests, async run(words: string) {
    const [group = "", name = "", ...args] = words.split(" ");
    const command = reviewMore[group][name];
    const parsed = parseArguments(command, [...args, "--repo", repo]);
    validate(command, parsed);
    return JSON.parse(gh.serialize(await command.run(gh, parsed)));
  } };
}

test("checkout describes the base repository pull ref without changing a worktree", async () => {
  const f = fixture({ head: { sha, ref: "fork-branch" } });
  expect(await f.run("pr checkout 4")).toMatchObject({ ref: "refs/pull/4/head", headSha: sha });
  expect(f.requests).toEqual([{ method: "GET", path: "/repos/sample/tools/pulls/4", body: null }]);
});

for (const [command, method, path, body] of [
  ["issue lock 4 --reason spam", "PUT", "issues/4/lock", { lock_reason: "spam" }],
  ["pr unlock 4", "DELETE", "issues/4/lock", null],
  ["issue react 4 --content eyes", "POST", "issues/4/reactions", { content: "eyes" }],
  ["issue add-sub-issue 4 --sub-issue-id 71", "POST", "issues/4/sub_issues", { sub_issue_id: 71 }],
  ["pr dismiss-review 4 --review-id 13 --message obsolete", "PUT", "pulls/4/reviews/13/dismissals", { message: "obsolete" }],
  ["pr edit-comment 71 --body replacement", "PATCH", "pulls/comments/71", { body: "replacement" }],
  ["pr delete-comment 71 --confirm 71", "DELETE", "pulls/comments/71", null],
  [`pr line-comment 4 --commit ${sha} --line 9 --start-line 5 --side LEFT --path x --body fix`, "POST", "pulls/4/comments",
    { commit_id: sha, line: 9, start_line: 5, side: "LEFT", start_side: "LEFT", path: "x", body: "fix" }],
  ["pr pending-review 4 --body draft", "POST", "pulls/4/reviews", { body: "draft" }],
  ["pr submit-review 4 --review-id 13 --event request_changes --body fix", "POST", "pulls/4/reviews/13/events", { event: "REQUEST_CHANGES", body: "fix" }],
] as const) {
  test(`${command} sends only the intended mutation`, async () => {
    const f = fixture({ id: 7, html_url: marker, body: "private prose" });
    const result = await f.run(command);
    expect(f.requests).toEqual([{ method, path: `/repos/${repo}/${path}`, body }]);
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(result).not.toHaveProperty("body");
  });
}

for (const bad of ["issue delete 4 --confirm sample/tools#5", "pr delete-comment 8 --confirm 9", "issue react 4 --content wave",
  "issue add-sub-issue 4 --sub-issue-id 0", "pr submit-review 4 --review-id 2 --event comment", "issue transfer 4 --to ../x",
  `issue develop 4 --branch ../x --oid ${sha}`, `pr line-comment 4 --commit ${sha} --line 3 --start-line 5 --path x --body fix`,
  "pr pending-review 4 --comments [{\"line\":0,\"path\":\"x\",\"body\":\"fix\"}]",
]) {
  test(`refuses before transport: ${bad}`, async () => {
    const f = fixture();
    await expect(f.run(bad)).rejects.toMatchObject({ kind: "usage" });
    expect(f.requests).toEqual([]);
  });
}

const target = { data: { repository: { id: "R", issue: { id: "I" }, pullRequest: { id: "P" } }, destination: { id: "D" } } };
for (const [command, field, input] of [
  ["issue pin 4", "pinIssue", { issueId: "I" }],
  ["issue unpin 4", "unpinIssue", { issueId: "I" }],
  ["issue delete 4 --confirm sample/tools#4", "deleteIssue", { issueId: "I" }],
  ["issue transfer 4 --to sample/other", "transferIssue", { issueId: "I", repositoryId: "D" }],
  [`issue develop 4 --branch work/4 --oid ${sha}`, "createLinkedBranch", { issueId: "I", repositoryId: "R", name: "work/4", oid: sha }],
  ["pr revert 4 --title backout", "revertPullRequest", { pullRequestId: "P", title: "backout" }],
] as const) {
  test(`${command} binds resolved IDs and never retries an ambiguous write`, async () => {
    const f = fixture(target, new Response(null, { status: 502 }));
    await expect(f.run(command)).rejects.toMatchObject({ kind: "server" });
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]?.body).toMatchObject({ query: expect.stringContaining(`${field}(`), variables: { input } });
  });
}
