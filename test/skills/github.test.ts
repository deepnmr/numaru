import { afterAll, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { command as bugCommand } from "../../src/feedback/index.ts";

const skill = fileURLToPath(new URL("../../skills/github/", import.meta.url));
const program = join(skill, "scripts", "github.mjs");
const { commands, help, main, parseArguments, pick } = await import(program);
const { apiAddress, createGitHub, parseRepo, tokenSource } = await import(join(skill, "scripts", "wire.mjs"));

type Answer = { status?: number; body?: unknown; text?: string; headers?: Record<string, string> } | "broken";
type Call = { method: string; path: string; query: URLSearchParams; body: unknown; token: string | null };
type Route = Answer | Answer[] | ((call: Call) => Answer);

const token = "secret-token-of-the-test";
const sha = "a".repeat(40);
const other = "b".repeat(40);
const variables = (call: Call) => (call.body as { variables: Record<string, string | boolean | null> }).variables;
let calls: Call[];
let routes: Record<string, Route>;
let clock: number;
let pauses: number[];
beforeEach(() => {
  [calls, routes, clock, pauses] = [[], {}, 1_800_000_000_000, []];
});

/** A GitHub made of the routes of a test. A list of answers is given out one by one; the last one stays. */
const make = (extra: object = {}) =>
  createGitHub({
    api: "http://127.0.0.1:1/",
    token: tokenSource({ GH_TOKEN: token }),
    now: () => clock,
    sleep: async (ms: number) => {
      pauses.push(ms);
      clock += ms;
    },
    origin: async () => "git@github.com:o/n.git",
    fetch: async (address: string, init: RequestInit) => {
      const url = new URL(address);
      const headers = new Headers(init.headers);
      const call = { method: init.method ?? "GET", path: decodeURIComponent(url.pathname), query: url.searchParams, body: init.body ? JSON.parse(String(init.body)) : {}, token: headers.get("authorization") };
      calls.push(call);
      const route = routes[`${call.method} ${call.path}`];
      const answer = typeof route === "function" ? route(call) : Array.isArray(route) ? (route.length > 1 ? route.shift()! : route[0]!) : (route ?? { status: 404, body: { message: "Not Found" } });
      if (answer === "broken") throw new TypeError(`fetch failed for ${token}`);
      const status = answer.status ?? 200;
      return new Response(status === 204 ? null : (answer.text ?? JSON.stringify(answer.body ?? {})), { status, headers: answer.headers ?? {} });
    },
    ...extra,
  });
const ask = async (...words: string[]) => {
  const { out, err, code } = await main(words, make);
  const told = JSON.parse(out ?? err);
  return { code, told, kind: told.error?.kind };
};
const paths = () => calls.map((call) => `${call.method} ${call.path}`);

test("a repository is understood in every form people write, and nothing outside of GitHub is", () => {
  for (const text of ["o/n", "https://github.com/o/n", "https://github.com/o/n.git", "github.com/o/n/pull/3", "git@github.com:o/n.git", "ssh://git@github.com/o/n.git", "git@work:o/n.git", "https://user:pw@github.com/o/n"]) expect([text, parseRepo(text)?.full]).toEqual([text, "o/n"]);
  for (const text of ["", "n", "https://gitlab.com/o/n", "git@gitlab.com:o/n.git", "https://github.com.evil.example/o/n", "o/n/../x y", "https://github.com/o"]) expect([text, parseRepo(text)]).toEqual([text, undefined]);
});

test("the login: variables before gh, an empty one counts as absent, and a failed look is not kept", async () => {
  expect((await tokenSource({ GH_TOKEN: "a", GITHUB_TOKEN: "b" }, async () => ({ text: "c" })).get()).from).toBe("GH_TOKEN");
  expect((await tokenSource({ GH_TOKEN: "", GITHUB_TOKEN: "b" }, async () => ({ text: "c" })).get()).token).toBe("b");
  let there = false;
  const source = tokenSource({}, async () => (there ? { text: "late" } : { failed: "not logged in" }));
  await expect(source.get()).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("not logged in") });
  there = true;
  expect((await source.get()).token).toBe("late");
  let asked = 0;
  const once = tokenSource({}, async () => ({ text: `login ${++asked}` }));
  expect([(await once.get()).token, (await once.get()).token]).toEqual(["login 1", "login 1"]);
});

test("the token stays with the API: another address by variable, path, page link or log download never gets it", async () => {
  expect(() => apiAddress({ NUMARU_GITHUB_API: "https://api.github.com.evil.example" })).toThrow("on this computer");
  expect(apiAddress({})).toBe("https://api.github.com/");
  expect((await ask("api", "rest", "https://evil.example/x")).kind).toBe("usage");
  expect(calls).toHaveLength(0);
  routes["GET /repos/o/n/issues"] = { body: [{ number: 1 }], headers: { link: '<https://evil.example/next>; rel="next"' } };
  expect((await ask("issue", "list")).kind).toBe("invalid_response");
  expect(paths()).toEqual(["GET /repos/o/n/issues"]);
  routes["GET /repos/o/n/actions/jobs/5"] = { body: { id: 5, name: "test", conclusion: "failure", steps: [] } };
  routes["GET /repos/o/n/actions/jobs/5/logs"] = { status: 302, headers: { location: "https://store.example/log" } };
  routes["GET /log"] = { text: "\uFEFF2026-12-29T00:00:00.1Z \u001b[31mfirst\u001b[0m\n2026-12-29T00:00:01.1Z ##[error]second\n" };
  const { told } = await ask("run", "logs", "--job", "5");
  expect(told.items[0].lines).toEqual(["first", "##[error]second"]);
  expect(calls.at(-1)).toMatchObject({ path: "/log", token: null });
  expect(calls.at(-2)!.token).toBe(`Bearer ${token}`);
});

test("reads are repeated after a fault, writes never, and the token is not in the error", async () => {
  routes["GET /repos/o/n/issues/1"] = ["broken", { status: 502 }, { body: { number: 1, title: "t" } }];
  expect((await ask("issue", "view", "1")).told.title).toBe("t");
  expect(pauses).toEqual([1000, 2000]);
  routes["GET /repos/o/n/issues/2"] = { status: 503 };
  expect((await ask("issue", "view", "2")).kind).toBe("server");
  expect(paths().filter((path) => path.endsWith("/2"))).toHaveLength(4);
  for (const [answer, kind] of [["broken", "network"], [{ status: 502 }, "server"]] as const) {
    calls = [];
    routes["POST /repos/o/n/issues/1/comments"] = answer as Answer;
    const { told, code } = await ask("issue", "comment", "1", "--body", "hello");
    expect([told.error.kind, code, calls.length]).toEqual([kind, 1, 1]);
    expect(told.error.hint).toContain("before you send it again");
    expect(JSON.stringify(told)).not.toContain(token);
  }
  calls = [];
  routes["POST /graphql"] = "broken";
  expect((await ask("pr", "resolve", "--thread", "T")).kind).toBe("network");
  expect(calls).toHaveLength(1);
});

test("a limit of up to a minute is waited for, a longer one is told", async () => {
  const seconds = () => String(clock / 1000 + 40);
  routes["GET /repos/o/n/issues/1"] = [{ status: 429, headers: { "retry-after": "7" } }, { status: 403, body: { message: "You have exceeded a secondary rate limit" } }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": seconds() } }, { body: { number: 1 } }];
  expect((await ask("issue", "view", "1")).code).toBe(0);
  expect(pauses.slice(0, 2)).toEqual([7000, 60_000]);
  routes["GET /repos/o/n/issues/2"] = { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(clock / 1000 + 600) } };
  pauses = [];
  expect((await ask("issue", "view", "2")).kind).toBe("rate_limited");
  expect(pauses).toEqual([]);
  routes["GET /repos/o/n/issues/3"] = { status: 403, body: { message: "Resource not accessible" } };
  expect((await ask("issue", "view", "3")).kind).toBe("forbidden");
  pauses = [];
  routes["POST /graphql"] = [{ body: { errors: [{ type: "RATE_LIMITED", message: "limit" }] }, headers: { "x-ratelimit-reset": String(clock / 1000 + 5) } }, { body: { data: { ok: 1 } } }];
  expect((await ask("api", "graphql", "--query", "query { ok }")).told).toEqual({ ok: 1 });
  expect(pauses).toEqual([5000]);
});

test("a login that was renewed is read once more; a wrong one ends as auth", async () => {
  let current = "old";
  const source = tokenSource({}, async () => ({ text: current }));
  routes["GET /user"] = (call) => (call.token === "Bearer new" ? { body: { login: "me" } } : { status: 401, body: { message: "Bad credentials" } });
  const gh = make({ token: source });
  await expect(gh.rest("GET", "user")).rejects.toMatchObject({ kind: "auth" });
  current = "new";
  expect(await gh.rest("GET", "user")).toEqual({ login: "me" });
});

test("a renamed repository is followed for reads, and a write says that it moved", async () => {
  routes["GET /repos/o/n/issues/1"] = { status: 301, headers: { location: "http://127.0.0.1:1/repositories/9/issues/1" } };
  routes["GET /repositories/9/issues/1"] = { body: { number: 1, title: "here" } };
  expect((await ask("issue", "view", "1")).told.title).toBe("here");
  routes["POST /repos/o/n/issues"] = { status: 301, headers: { location: "http://127.0.0.1:1/repositories/9/issues" } };
  expect((await ask("issue", "create", "--title", "t")).kind).toBe("moved");
  expect(paths().filter((path) => path.startsWith("POST"))).toHaveLength(1);
});

test("lists go on over pages and say when rows are missing", async () => {
  const rows = (from: number) => Array.from({ length: 100 }, (_, at) => ({ number: from + at, ...(at === 0 ? { pull_request: {} } : {}) }));
  routes["GET /repos/o/n/issues"] = (call) => (call.query.get("page") === "2" ? { body: rows(100) } : { body: rows(0), headers: { link: '<http://127.0.0.1:1/repos/o/n/issues?page=2>; rel="next", <http://127.0.0.1:1/x>; rel="last"' } });
  const all = (await ask("issue", "list", "--limit", "500")).told;
  expect([all.items.length, all.truncated]).toEqual([198, false]);
  const some = (await ask("issue", "list", "--limit", "120", "--label", "a,b", "--label", "c")).told;
  expect([some.items.length, some.truncated]).toEqual([120, true]);
  expect(calls.at(-2)!.query.get("labels")).toBe("a,b,c");
});

const check = (name: string, conclusion: string | null, extra: object = {}) => ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, startedAt: "2026-12-29T00:00:00Z", isRequired: false, checkSuite: { app: { slug: "actions" }, workflowRun: { databaseId: 77, event: "pull_request", workflow: { name: "ci" } } }, ...extra });
const rollup = (nodes: object[], head = sha, page: object = { hasNextPage: false, endCursor: null }): Answer => ({ body: { data: { repository: { pullRequest: { headRefOid: head, baseRefName: "release/1", commits: { nodes: [{ commit: { statusCheckRollup: nodes.length ? { contexts: { pageInfo: page, nodes } } : null } }] } } } } } });
const noRules = () => {
  routes["GET /repos/o/n/branches/release/1"] = { body: {} };
  routes["GET /repos/o/n/rules/branches/release/1"] = { body: [] };
};

test("checks: every page, the latest run of each, and an exit status that stops a chain of commands", async () => {
  routes["POST /graphql"] = (call) =>
    variables(call).after
      ? rollup([check("unit", "SUCCESS", { startedAt: "2026-12-29T01:00:00Z" }), check("lint", "SKIPPED"), { __typename: "StatusContext", context: "deploy", state: "PENDING", isRequired: true }])
      : rollup([check("unit", "FAILURE")], sha, { hasNextPage: true, endCursor: "c" });
  const { told, code } = await ask("pr", "checks", "3");
  expect(told.counts).toEqual({ pass: 1, fail: 0, pending: 1, skipping: 1, cancel: 0 });
  expect([code, told.checks[0].runId, told.checks[0].id]).toEqual([8, 77, undefined]);
  expect((await ask("pr", "checks", "3", "--required")).told.checks.map((entry: { name: string }) => entry.name)).toEqual(["deploy"]);
  routes["POST /graphql"] = rollup([check("unit", "TIMED_OUT", { startedAt: "2026-12-29T02:00:00Z" }), check("unit", "SUCCESS")]);
  expect((await ask("pr", "checks", "3")).code).toBe(1);
  routes["POST /graphql"] = rollup([check("unit", null, { startedAt: null }), check("unit", "SUCCESS")]);
  expect((await ask("pr", "checks", "3")).code).toBe(8);
  routes["POST /graphql"] = { body: { data: { repository: { pullRequest: null } } } };
  expect((await ask("pr", "checks", "3")).kind).toBe("not_found");
});

test("wait: a pass right after a push needs the same checks twice", async () => {
  noRules();
  routes["POST /graphql"] = [rollup([check("quick", "SUCCESS")]), rollup([check("quick", "SUCCESS"), check("slow", null)]), rollup([check("quick", "SUCCESS"), check("slow", "SUCCESS")])];
  const { told, code } = await ask("pr", "wait", "3", "--head", sha);
  expect([told.verdict, code, told.polls, told.counts.pass, told.headSha]).toEqual(["pass", 0, 3, 2, sha]);
  expect(pauses).toEqual([30_000, 30_000]);
});

test("wait: a check that the base demands and that never came is pending until the time is up", async () => {
  noRules();
  routes["GET /repos/o/n/rules/branches/release/1"] = { body: [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "e2e" }] } }] };
  routes["POST /graphql"] = rollup([check("unit", "SUCCESS")]);
  const { told, code } = await ask("pr", "wait", "3", "--timeout", "5", "--interval", "1");
  expect([told.verdict, code, told.pending, told.requiredChecks]).toEqual(["timeout", 8, ["e2e"], ["e2e"]]);
  expect(pauses[0]).toBe(10_000);
  expect(told.waitedSeconds).toBe(300);
});

test("wait: the first failure ends it, --all does not, and a cancelled check is no pass", async () => {
  noRules();
  const both = rollup([check("unit", "CANCELLED"), check("slow", null)]);
  routes["POST /graphql"] = both;
  const first = await ask("pr", "wait", "3");
  expect([first.told.verdict, first.code, first.told.failing[0].runId, first.told.pending]).toEqual(["fail", 1, 77, ["slow"]]);
  routes["POST /graphql"] = [both, rollup([check("unit", "CANCELLED"), check("slow", "SUCCESS")])];
  expect((await ask("pr", "wait", "3", "--all")).told.polls).toBe(2);
});

test("wait: another head is no verdict at first and head_moved later; no checks are no pass", async () => {
  noRules();
  routes["POST /graphql"] = [rollup([check("unit", "SUCCESS")], other), rollup([check("unit", "SUCCESS")]), rollup([check("unit", "SUCCESS")])];
  expect((await ask("pr", "wait", "3", "--head", sha)).told.verdict).toBe("pass");
  routes["POST /graphql"] = rollup([check("unit", "SUCCESS")], other);
  const moved = await ask("pr", "wait", "3", "--head", sha);
  expect([moved.told.verdict, moved.code, moved.told.waitedSeconds]).toEqual(["head_moved", 1, 120]);
  routes["POST /graphql"] = rollup([]);
  const none = await ask("pr", "wait", "3");
  expect([none.told.verdict, none.code, none.told.waitedSeconds]).toEqual(["no_checks", 1, 120]);
});

test("wait: a fault of GitHub does not end it, a wrong number does; unreadable rules are told as null", async () => {
  routes["POST /graphql"] = [{ status: 502 }, { status: 502 }, { status: 502 }, { status: 502 }, rollup([check("unit", "SUCCESS")])];
  const { told } = await ask("pr", "wait", "3", "--grace", "0");
  expect([told.verdict, told.missedPolls, told.requiredChecks]).toEqual(["pass", 1, null]);
  routes["POST /graphql"] = { body: { errors: [{ type: "NOT_FOUND", message: "none" }] } };
  expect((await ask("pr", "wait", "3")).kind).toBe("not_found");
});

const run = (extra: object) => ({ body: { id: 9, status: "completed", conclusion: "success", head_sha: sha, run_attempt: 1, ...extra } });

test("run wait: the end of the right attempt, with the failed jobs", async () => {
  routes["GET /repos/o/n/actions/runs/9"] = [run({ conclusion: "success" }), run({ status: "in_progress", conclusion: null, run_attempt: 2 }), run({ conclusion: "failure", run_attempt: 2 })];
  routes["GET /repos/o/n/actions/runs/9/jobs"] = { body: { jobs: [{ id: 1, name: "a", conclusion: "success" }, { id: 2, name: "b", conclusion: "failure", steps: [{ number: 3, name: "Test", conclusion: "failure" }] }] } };
  const { told, code } = await ask("run", "wait", "9", "--attempt", "2");
  expect([told.verdict, code, told.polls, told.failedJobs]).toEqual(["fail", 1, 3, [{ id: 2, name: "b", status: undefined, conclusion: "failure", failedSteps: ["3 Test"], url: null }].map((job) => JSON.parse(JSON.stringify(job)))]);
});

test("logs: failed jobs, one step, a search, the end kept when it is too long, and one lost log does not lose the others", async () => {
  const steps = [{ number: 1, name: "Set up", started_at: "2026-12-29T00:00:00Z", completed_at: "2026-12-29T00:00:05Z", conclusion: "success" }, { number: 2, name: "Run tests", started_at: "2026-12-29T00:00:10Z", completed_at: "2026-12-29T00:00:20Z", conclusion: "failure" }];
  routes["GET /repos/o/n/actions/runs/9/jobs"] = { body: { jobs: [{ id: 1, name: "good", conclusion: "success", steps }, { id: 2, name: "bad", conclusion: "failure", steps }, { id: 3, name: "gone", conclusion: "failure", steps }, { id: 4, name: "never", conclusion: "cancelled", steps: [] }] } };
  routes["GET /repos/o/n/actions/jobs/2/logs"] = { text: "2026-12-29T00:00:01.0Z setup\n2026-12-29T00:00:12.0Z one\nmore of one\n2026-12-29T00:00:13.0Z ##[error]two\n2026-12-29T00:00:30.0Z tidy\n" };
  const { told } = await ask("run", "logs", "9");
  expect(told.items.map((item: { name: string }) => item.name)).toEqual(["bad", "gone"]);
  expect(told.items[0].lines).toEqual(["setup", "one", "more of one", "##[error]two", "tidy"]);
  expect(told.items[1].error).toStartWith("not_found");
  const lines = async (...words: string[]) => (await ask("run", "logs", "9", ...words)).told.items[0].lines;
  expect(await lines("--step", "tests")).toEqual(["one", "more of one", "##[error]two"]);
  expect(await lines("--grep", "##\\[ERROR\\]")).toEqual(["##[error]two"]);
  expect(await lines("--tail", "1")).toEqual(["tidy"]);
  expect(await lines("--max-bytes", "4")).toEqual(["tidy"]);
  expect((await ask("run", "logs", "9", "--grep", "[")).kind).toBe("usage");
  expect((await ask("run", "logs")).kind).toBe("usage");
  routes["GET /repos/o/n/actions/runs/9/jobs"] = { body: { jobs: [] } };
  expect((await ask("run", "logs", "9")).told.note).toContain("no jobs");
});

const pull = { number: 3, node_id: "PR", html_url: "u", state: "open", draft: false, head: { ref: "feature/x", sha, repo: { full_name: "o/n" } } };

test("merge: only a whole commit, sent along; a branch that moved is a conflict and is asked for once", async () => {
  expect((await ask("pr", "merge", "3")).told.error.message).toContain("--match-head is missing");
  expect((await ask("pr", "merge", "3", "--match-head", "abc1234")).kind).toBe("usage");
  expect(calls).toHaveLength(0);
  routes["GET /repos/o/n"] = { body: { allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: true } };
  routes["GET /repos/o/n/pulls/3"] = { body: pull };
  routes[`GET /repos/o/n/commits/${sha}/status`] = { body: { statuses: [] } };
  routes["PUT /repos/o/n/pulls/3/merge"] = { body: { merged: true, sha: other } };
  routes["DELETE /repos/o/n/git/refs/heads/feature/x"] = { status: 422, body: { message: "Reference does not exist" } };
  const { told } = await ask("pr", "merge", "3", "--match-head", sha, "--delete-branch");
  expect(told).toMatchObject({ merged: true, method: "squash", sha: other, branchDeleted: true });
  expect(calls.find((call) => call.method === "PUT")!.body).toEqual({ sha, merge_method: "squash" });
  expect((await ask("pr", "merge", "3", "--match-head", sha, "--method", "merge")).told.error).toMatchObject({ kind: "conflict", hint: "allowed: squash, rebase" });
  calls = [];
  routes["PUT /repos/o/n/pulls/3/merge"] = { status: 409, body: { message: "Head branch was modified" } };
  expect((await ask("pr", "merge", "3", "--match-head", sha)).kind).toBe("conflict");
  expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1);
});

test("merge --auto leaves it to GitHub, and merges what is ready already", async () => {
  routes["GET /repos/o/n"] = { body: {} };
  routes["GET /repos/o/n/pulls/3"] = { body: pull };
  routes[`GET /repos/o/n/commits/${sha}/status`] = { body: { statuses: [] } };
  routes["POST /graphql"] = { body: { data: { enablePullRequestAutoMerge: {} } } };
  expect((await ask("pr", "merge", "3", "--match-head", sha, "--auto")).told).toMatchObject({ merged: false, autoMerge: true });
  expect(variables(calls.at(-1)!)).toMatchObject({ id: "PR", head: sha, way: "MERGE" });
  routes["POST /graphql"] = { body: { errors: [{ type: "UNPROCESSABLE", message: "Pull request is in clean status" }] } };
  routes["PUT /repos/o/n/pulls/3/merge"] = { body: { merged: true, sha: other } };
  expect((await ask("pr", "merge", "3", "--match-head", sha, "--auto")).told).toMatchObject({ merged: true, autoMerge: false });
});

test("a pull request that was opened is told as opened, even when a label fails", async () => {
  routes["GET /repos/o/n"] = { body: { default_branch: "trunk" } };
  routes["POST /repos/o/n/pulls"] = { body: pull };
  const { told, code } = await ask("pr", "create", "--title", "T", "--head", "feature/x", "--label", "none");
  expect([code, told.number, told.base, told.warnings[0]]).toEqual([0, 3, "trunk", expect.stringContaining("labels")]);
});

test("reviews: both lists over their own pages; only open threads when asked", async () => {
  const page = (nodes: object[], next: string | null) => ({ pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes });
  const thread = (id: string, isResolved: boolean) => ({ id, path: "a.ts", line: 4, startLine: 4, isResolved, isOutdated: false, comments: { totalCount: 1, nodes: [{ databaseId: 1, author: null, body: "b" }] } });
  routes["POST /graphql"] = (call) => {
    const { noReviews, threads } = variables(call);
    return { body: { data: { repository: { pullRequest: { reviewDecision: "CHANGES_REQUESTED", ...(noReviews ? {} : { reviews: page([{ author: { login: "r" }, state: "COMMENTED", body: "x" }], null) }), reviewThreads: threads ? page([thread("T2", false)], null) : page([thread("T1", true)], "next") } } } } };
  };
  const all = (await ask("pr", "reviews", "3")).told;
  expect([all.reviews.length, all.threads.map((entry: { id: string }) => entry.id), all.threads[0].startLine]).toEqual([1, ["T1", "T2"], null]);
  expect((await ask("pr", "reviews", "3", "--unresolved")).told.threads.map((entry: { id: string }) => entry.id)).toEqual(["T2"]);
});

test("arguments: numbers, addresses of pages, lists, files; what is wrong is told before anything is sent", async () => {
  const { pr, run: runs, api } = commands;
  expect(parseArguments(pr.view, ["https://github.com/x/y/pull/8", "--no-body"])).toEqual({ number: 8, repo: "x/y", noBody: true });
  expect(parseArguments(pr.create, ["--title=a=b", "--head", "h", "--body-file", "-", "--label", "a,b"], (path: string) => `text of ${path}`)).toEqual({ title: "a=b", head: "h", body: "text of -", label: ["a", "b"] });
  expect(parseArguments(runs.start, ["--workflow", "r.yml", "--input", "a=1,2"]).input).toEqual(["a=1,2"]);
  expect(parseArguments(api.rest, ["user", "--body", '{"a":1}']).body).toEqual({ a: 1 });
  for (const words of [["pr", "view"], ["pr", "view", "x"], ["pr", "view", "1", "2"], ["pr", "view", "1", "--nope"], ["pr", "view", "1", "--comments"], ["pr", "view", "1", "--comments", "-1"], ["pr", "list", "--state", "gone"], ["pr", "review", "1"], ["pr", "review", "1", "--event", "!"], ["pr", "review", "1", "--event", "comment"], ["pr", "ready", "1", "--undo=no"], ["pr", "nothing"], ["pr", "constructor"], ["nothing"], ["issue", "edit", "1"]]) {
    const { kind, code } = await ask(...words);
    expect([words, kind, code]).toEqual([words, "usage", 2]);
  }
  expect(calls).toHaveLength(0);
});

test("resource URLs keep the repository and number for matching commands", () => {
  for (const [command, path] of [
    [commands.issue.view, "issues/8#issuecomment-1"],
    [commands.issue.lock, "issues/8"],
    [commands.issue.comments, "issues/8"],
    [commands.issue.comments, "pull/8"],
    [commands.pr.lock, "pull/8"],
    [commands.pr.files, "pull/8/files"],
    [commands.run.logs, "actions/runs/8?check_suite_focus=true"],
  ]) {
    expect(parseArguments(command, [`https://github.com/x/y/${path}`])).toEqual({ repo: "x/y", number: 8 });
  }
  expect(parseArguments(commands.milestone.delete, ["8", "--confirm", "x/y#8"])).toMatchObject({ number: 8 });
});

for (const [group, name, path, ...extra] of [
  ["milestone", "delete", "issues/8", "--confirm", "x/y#8"],
  ["pr", "delete-comment", "pull/8", "--confirm", "8"],
  ["run", "job", "actions/runs/8"],
  ["issue", "view", "pull/8"],
  ["issue", "comments", "actions/runs/8"],
  ["issue", "lock", "pull/8"],
  ["pr", "view", "actions/runs/8"],
  ["run", "cancel", "issues/8"],
  ["pr", "view", "pull/8oops"],
] as const) {
  test(`${group} ${name} rejects ${path} before sending`, async () => {
    const { code, kind } = await ask(group, name, `https://github.com/x/y/${path}`, ...extra);
    expect(paths()).toEqual([]);
    expect([code, kind]).toEqual([2, "usage"]);
  });
}

test("pick keeps the named fields, in lists too, and help names every command", () => {
  expect(pick({ a: [{ b: 1, c: 2 }], d: null, e: 3 }, ["a.b", "d", "x.y"])).toEqual({ a: [{ b: 1 }], d: null, x: null });
  const page = help();
  for (const [group, list] of Object.entries(commands)) for (const name of Object.keys(list as object)) expect(page + help(group)).toContain(`  ${name.padEnd(14)} `);
  expect(help("pr", "merge")).toContain("<number> --match-head <text> [--method merge|squash|rebase]");
});

test("the texts of the skill name only commands and options that exist", () => {
  for (const file of ["SKILL.md", "references/waiting.md"]) {
    const text = readFileSync(join(skill, file), "utf8");
    for (const [, group, name, rest] of text.matchAll(/(?:github\.mjs |`)(pr|issue|run|api|auth) ([a-z-]+)([^`\n|;>]*)/g)) {
      const command = commands[group!]?.[name!];
      expect([file, group, name, command !== undefined]).toEqual([file, group, name, true]);
      const known = { repo: "", pick: "", ...command.options };
      for (const [, option] of (rest ?? "").matchAll(/--([a-z-]+)/g)) expect([file, name, option, option! in known || option!.replace(/-file$/, "") in known]).toEqual([file, name, option, true]);
    }
  }
});

const dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-gh-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("as a program: JSON on stdout, errors on stderr, exit statuses, and no login needed for help", async () => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => Response.json({ number: 1, title: "t", body: (await request.text()) || "x".repeat(300_000) }) });
  const env = { PATH: process.env.PATH!, HOME: dir, GH_TOKEN: token, NUMARU_GITHUB_API: server.url.href };
  const start = async (words: string[], extra: Record<string, string> = {}) => {
    const child = Bun.spawn(["node", program, ...words], { cwd: dir, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
    return { out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text(), code: await child.exited };
  };
  try {
    const good = await start(["issue", "view", "1", "--repo", "o/n"]);
    expect([good.code, JSON.parse(good.out).body.length, good.err]).toEqual([0, 300_000, ""]);
    const lost = await start(["issue", "view", "1"]);
    expect([lost.code, lost.out, JSON.parse(lost.err).error.kind]).toEqual([2, "", "usage"]);
    writeFileSync(join(dir, "text.md"), 'with "quotes" and $(marks)\n');
    const sent = await start(["issue", "edit", "1", "--repo", "o/n", "--body-file", "text.md"]);
    expect(sent.code).toBe(0);
    const away = await start(["auth", "status"], { NUMARU_GITHUB_API: "https://evil.example/" });
    expect([away.code, JSON.parse(away.err).error.kind]).toEqual([2, "usage"]);
  } finally {
    server.stop(true);
  }
  const shown = spawnSync("node", [program, "pr", "--help"], { env: { PATH: process.env.PATH!, HOME: dir }, encoding: "utf8" });
  expect([shown.status, shown.stdout.includes("update-branch")]).toEqual([0, true]);
});

test("a missing or broken command is told to the user with /bug, never filed as an issue by itself", () => {
  const sentence = readFileSync(join(skill, "SKILL.md"), "utf8").split(/(?<=\.)\s/).find((part) => part.includes(`/${bugCommand}`));
  expect(sentence).toMatch(/tell the user/);
  expect(sentence).toMatch(/issue/);
});
