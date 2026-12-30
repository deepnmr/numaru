import { expect, test } from "bun:test";

const scripts = new URL("../../skills/github/scripts/", import.meta.url);
const { community } = await import(new URL("community.mjs", scripts).href);
const { createGitHub } = await import(new URL("wire.mjs", scripts).href);
const { validate } = await import(new URL("schema.mjs", scripts).href);
const { parseArguments } = await import(new URL("github.mjs", scripts).href);
const repo = "lab/board";

function session(...responses: readonly unknown[]) {
  const calls: { route: string; payload: unknown }[] = [];
  const gh = createGitHub({
    api: "https://fixture.invalid/",
    token: { get: async () => ({ token: "community-fixture" }) },
    origin: async () => repo,
    fetch: async (url: string, request: RequestInit) => {
      const response = responses[calls.length];
      const payload: unknown = request.body ? JSON.parse(String(request.body)) : null;
      calls.push({ route: `${request.method} ${new URL(url).pathname}`, payload });
      return response instanceof Response ? response : Response.json(response ?? {});
    },
  });
  async function execute(line: string) {
    const [group = "", action = "", ...words] = line.split(" ");
    const command = community[group][action];
    expect(command.readOnly).toBe(false);
    const args = parseArguments(command, words);
    validate(command, args);
    return command.run(gh, args);
  }
  return { execute, calls };
}

const lookup = { data: {
  repository: { id: "R1", discussionCategory: { id: "Q1" }, discussion: { id: "D6" } },
  node: { id: "C7", discussion: { id: "D6" } },
} };
for (const [line, field, input] of [
  ["create --category ideas --title Idea --body plan", "createDiscussion", { repositoryId: "R1", categoryId: "Q1", title: "Idea", body: "plan" }],
  ["edit 6 --body revised", "updateDiscussion", { discussionId: "D6", body: "revised" }],
  ["comment 6 --body answer", "addDiscussionComment", { discussionId: "D6", body: "answer" }],
  ["close 6 --confirm lab/board#6", "closeDiscussion", { discussionId: "D6", reason: "RESOLVED" }],
  ["mark-answer 6 --comment-id C7", "markDiscussionCommentAsAnswer", { id: "C7" }],
  ["delete 6 --confirm lab/board#6", "deleteDiscussion", { discussionId: "D6" }],
] as const) {
  test(`discussion ${line} resolves the target before a single mutation`, async () => {
    const f = session(lookup, { data: { [field]: { __typename: "Payload" } } });
    await f.execute(`discussion ${line}`);
    expect(f.calls).toEqual([
      { route: "POST /graphql", payload: { query: expect.stringMatching(/^query/), variables: {
        owner: "lab", name: "board", ...("categoryId" in input ? { category: "ideas" } : { number: 6 }),
        ...("id" in input ? { comment: "C7" } : {}),
      } } },
      { route: "POST /graphql", payload: { query: expect.stringMatching(`^mutation.*${field}\\(`), variables: { input } } },
    ]);
  });
}

test("a comment on another discussion cannot be accepted", async () => {
  const f = session({ data: { ...lookup.data, node: { id: "C7", discussion: { id: "other" } } } });
  await expect(f.execute("discussion mark-answer 6 --comment-id C7")).rejects.toMatchObject({ kind: "not_found" });
  expect(f.calls).toHaveLength(1);
});

test("a lost mutation response does not cause a duplicate comment", async () => {
  const f = session(lookup, new Response(null, { status: 503 }));
  await expect(f.execute("discussion comment 6 --body answer")).rejects.toMatchObject({ kind: "server" });
  expect(f.calls).toHaveLength(2);
});

for (const [line, route, payload] of [
  ["milestone create --title Beta --due-on 2027-05-01T00:00:00Z", "POST /repos/lab/board/milestones", { title: "Beta", due_on: "2027-05-01T00:00:00Z" }],
  ["milestone edit 3 --state closed --confirm lab/board#3", "PATCH /repos/lab/board/milestones/3", { state: "closed" }],
  ["milestone delete 3 --confirm lab/board#3", "DELETE /repos/lab/board/milestones/3", null],
  ["label edit --name triage/ui?# --new-name UI --color abc123", "PATCH /repos/lab/board/labels/triage%2Fui%3F%23", { new_name: "UI", color: "abc123" }],
  ["notification read 39", "PATCH /notifications/threads/39", null],
  ["notification done 39 --confirm 39", "DELETE /notifications/threads/39", null],
  ["notification subscribe 39", "PUT /notifications/threads/39/subscription", { ignored: false }],
] as const) {
  test(`${line} limits the write to its REST target`, async () => {
    const f = session({ description: "private", number: 3 });
    const result = await f.execute(line);
    expect(f.calls).toEqual([{ route, payload }]);
    expect(result).not.toHaveProperty("description");
  });
}

test("clone skips existing names case-insensitively and forwards only label fields", async () => {
  const f = session([{ name: "BUG", color: "123456" }, { name: "docs", color: "000000", description: "guide", id: 8 }], [{ name: "bug" }], {});
  const result = await f.execute("label clone --from lab/base --confirm lab/board");
  expect(f.calls).toEqual([
    { route: "GET /repos/lab/base/labels", payload: null },
    { route: "GET /repos/lab/board/labels", payload: null },
    { route: "POST /repos/lab/board/labels", payload: { name: "docs", color: "000000", description: "guide" } },
  ]);
  expect(result).toMatchObject({ created: 1, skipped: 1 });
});

for (const line of [
  "discussion delete 6", "discussion delete 6 --confirm lab/other#6", "discussion close 6 --confirm lab/board#7",
  "discussion edit 6", "discussion comment 6 --body=", "discussion mark-answer 6 --comment-id=",
  "milestone delete 3 --confirm lab/board#2", "milestone edit 3 --state closed", "milestone edit 3",
  "milestone create --title Beta --due-on tomorrow", "label edit --name old", "label edit --name old --color red",
  "label clone --from ../base --confirm lab/board", "label clone --from lab/base --confirm lab/base",
  "notification done 39 --confirm 40", "notification read 0", "notification subscribe 39 --ignored",
]) {
  test(`no transport for ${line}`, async () => {
    const f = session();
    await expect(f.execute(line)).rejects.toMatchObject({ kind: "usage" });
    expect(f.calls).toEqual([]);
  });
}
