import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { codexAccount, createUsage, parseClaude, parseCodex, readCache } from "../../src/panel/usage.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
let clock = 1_800_000_000_000;
beforeEach(() => {
  fake = createFake();
  clock = 1_800_000_000_000;
});
afterEach(() => fake.dispose());

const token = `${"a".repeat(20)}.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })).toString("base64url")}.${"b".repeat(20)}`;
const signIn = (logins: object) => {
  mkdirSync(join(fake.home, "agent"), { recursive: true });
  writeFileSync(join(fake.home, "agent", "auth.json"), JSON.stringify(logins), { mode: 0o600 });
};
const claude = { limits: [{ kind: "session", percent: 40, resets_at: "2027-01-15T08:00:00Z" }, { kind: "weekly_all", percent: 12 }, { kind: "weekly_scoped", percent: 7, scope: { model: { display_name: "Opus" } } }, { kind: "x" }] };
const path = () => join(fake.home, "cache", "usage.json");
const world = (reply: (url: string) => Response | Promise<Response>) => {
  const asked: { url: string; headers: Record<string, string>; redirect: unknown }[] = [];
  const make = () =>
    createUsage({
      agentDir: join(fake.home, "agent"),
      path: path(),
      pollMs: 150_000,
      onChange: () => {},
      now: () => clock,
      fetcher: async (url, init) => {
        asked.push({ url, headers: init.headers as Record<string, string>, redirect: init.redirect });
        return reply(url);
      },
    });
  return { asked, make };
};

test("both vendors' answers become windows with a length and an end", () => {
  expect(parseClaude(claude).map(({ label, percent, lengthMs }) => [label, percent, lengthMs])).toEqual([["5h", 40, 18_000_000], ["7d", 12, 604_800_000], ["Opus", 7, 604_800_000]]);
  expect(parseClaude({ five_hour: { utilization: 3 }, seven_day: null })).toMatchObject([{ label: "5h", percent: 3 }]);
  expect(parseCodex({ rate_limit: { primary_window: { used_percent: 9, limit_window_seconds: 18_000, reset_at: 1000 }, secondary_window: { used_percent: 1, limit_window_seconds: 604_800 } } })).toEqual([
    { label: "5h", percent: 9, resetsAt: 1_000_000, lengthMs: 18_000_000 },
    { label: "7d", percent: 1, resetsAt: undefined, lengthMs: 604_800_000 },
  ]);
  for (const answer of [null, [], "x", { limits: "x" }, { rate_limit: 1 }]) expect([parseClaude(answer), parseCodex(answer)]).toEqual([[], []]);
  expect(codexAccount(token)).toBe("acc-1");
  expect(codexAccount("no token")).toBeUndefined();
});

test("nobody is asked without a subscription login", async () => {
  signIn({ anthropic: { type: "api_key", key: "k".repeat(60) } });
  const { asked, make } = world(() => Response.json(claude));
  const usage = make();
  await usage.poll();
  expect(asked).toEqual([]);
  expect(usage.entries()).toEqual({});
});

test("sessions share the numbers, and ask again only when they are old", async () => {
  signIn({ anthropic: { type: "oauth", access: token }, "openai-codex": { type: "oauth", access: token } });
  const { asked, make } = world((url) => Response.json(url.includes("anthropic") ? claude : { rate_limit: { primary_window: { used_percent: 5 } } }));
  const [one, two] = [make(), make()];
  await one.poll();
  expect(asked.map(({ url }) => url)).toEqual(["https://api.anthropic.com/api/oauth/usage", "https://chatgpt.com/backend-api/wham/usage"]);
  expect(asked[1]).toMatchObject({ redirect: "error", headers: { "ChatGPT-Account-Id": "acc-1", authorization: `Bearer ${token}` } });
  await two.poll();
  expect(asked).toHaveLength(2);
  expect(two.entries().claude!.windows).toHaveLength(3);
  clock += 160_000;
  await two.poll();
  expect(asked).toHaveLength(3);
  clock += 160_000;
  await one.poll();
  expect(asked).toHaveLength(5);
  expect(statSync(path()).mode & 0o777).toBe(0o600);
  expect(readFileSync(path(), "utf8")).not.toContain(token);
});

test("a request another session has announced is not made twice", async () => {
  signIn({ anthropic: { type: "oauth", access: token } });
  const gate = Promise.withResolvers<Response>();
  const { asked, make } = world(() => gate.promise);
  const first = make().poll();
  await make().poll();
  expect(asked).toHaveLength(1);
  gate.resolve(Response.json(claude));
  await first;
  expect(readCache(path())).toMatchObject({ claims: {}, entries: { claude: { updatedAt: clock } } });
});

test("a refusal keeps the last numbers and is respected by every session", async () => {
  signIn({ anthropic: { type: "oauth", access: token } });
  let reply = () => Response.json(claude);
  const { asked, make } = world(() => reply());
  await make().poll();
  clock += 400_000;
  reply = () => new Response("", { status: 429, headers: { "retry-after": "999999" } });
  const usage = make();
  await usage.poll();
  expect(usage.entries().claude).toMatchObject({ error: "asked too often", retryAt: clock + 3_600_000, windows: [{ percent: 40 }, {}, {}] });
  clock += 3_000_000;
  await make().poll();
  expect(asked).toHaveLength(2);
  clock += 700_000;
  reply = () => new Response("", { status: 401 });
  await usage.poll();
  expect(usage.entries().claude).toMatchObject({ error: "login has run out, use /login", retryAt: clock + 300_000 });
});

test("a login without a usable token is said, not sent", async () => {
  signIn({ anthropic: { type: "oauth", access: "short" } });
  const { asked, make } = world(() => Response.json(claude));
  const usage = make();
  await usage.poll();
  expect(asked).toEqual([]);
  expect(usage.entries().claude!.error).toContain("/login");
});

test("damaged numbers are left out", () => {
  mkdirSync(join(fake.home, "cache"), { mode: 0o700 });
  for (const text of ["{", "[]", '{"entries":{"claude":{"windows":[{"label":1},{"label":"5h","percent":"x"}],"updatedAt":"x"},"other":{}}}']) {
    writeFileSync(path(), text, { mode: 0o600 });
    expect(readCache(path()).entries.claude?.windows ?? []).toEqual([]);
  }
});
