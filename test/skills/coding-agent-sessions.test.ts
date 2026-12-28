import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const skill = fileURLToPath(new URL("../../skills/coding-agent-sessions/", import.meta.url));
const finder = join(skill, "scripts", "sessions.mjs");
const node = Bun.which("node")!;

let dir: string;
let home: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-sessions-")));
  home = join(dir, "home");
  mkdirSync(home);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Row = Record<string, unknown>;
interface Found {
  platform: string;
  id: string;
  path: string;
  cwd: string | null;
  created_at: string | null;
  model: string | null;
  provider: string | null;
  first_user_message: string;
  last_user_message: string;
  parent_id: string | null;
  agent: string | null;
  subagent_count: number;
  detail_hint: string;
  usage: Row;
  match_reasons?: { query: string; platform: string; field: string; snippet: string }[];
}
interface Answer {
  count: number;
  results: Found[];
  queries?: { query: string; count: number; results: Found[] }[];
}
interface Read {
  count: number;
  results: { session: Found; prompts: { first_user_message: string; last_user_message: string }; events: Row[]; subagents: Found[] }[];
}

function run(args: string[], env: Record<string, string> = {}) {
  const done = spawnSync(node, [finder, ...args], {
    encoding: "utf8",
    cwd: dir,
    maxBuffer: 64 * 1024 * 1024,
    env: { PATH: dirname(node), HOME: home, CODEX_HOME: "", OPENCODE_HOME: "", APPDATA: "", XDG_DATA_HOME: "", NUMARU_HOME: "", ...env },
  });
  return { code: done.status, error: done.stderr, output: done.stdout, value: done.stdout.startsWith("{") ? JSON.parse(done.stdout) : undefined };
}
const ok = <T = Answer>(...args: string[]): T => {
  const done = run(args);
  expect(done.error).toBe("");
  expect(done.code).toBe(0);
  return done.value as T;
};
const ids = (answer: Answer) => answer.results.map((item) => `${item.platform}:${item.id}`).sort();

function lines(path: string, rows: Row[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  return path;
}
function json(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
  return path;
}
function database(path: string, ...statements: string[]) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  for (const statement of statements) db.run(statement);
  db.close();
  return path;
}
function piSession(path: string, id: string, cwd: string, prompts: string[], more: Row[] = []) {
  return lines(path, [
    { type: "session", version: 3, id, timestamp: "2026-07-20T10:00:00.000Z", cwd },
    { type: "model_change", provider: "anthropic", modelId: "claude-x", timestamp: "2026-07-20T10:00:00.001Z" },
    ...prompts.map((text, index) => ({ type: "message", timestamp: `2026-07-20T10:0${index + 1}:00.000Z`, message: { role: "user", content: [{ type: "text", text }] } })),
    { type: "message", timestamp: "2026-07-20T10:09:00.000Z", message: { role: "assistant", content: "done", usage: { input: 10, output: 5, cacheRead: 90, cacheWrite: 0, totalTokens: 105, cost: { total: 0.25 } } } },
    ...more,
  ]);
}

test("numaru, its helpers and the other pi products are separate stores, each in all its homes", () => {
  piSession(join(home, ".numaru/agent/sessions/--w--/2026-07-20T10-00-00-000Z_nmr-1.jsonl"), "nmr-1", "/w", ["first ask", "middle ask", "last ask"]);
  piSession(join(home, ".numaru/workers/w-1/session/a.jsonl"), "inner", "/w", ["node prompt"]);
  json(join(home, ".numaru/workers/w-1/record.json"), { id: "w-1", owner: "graph:run-7:scan", title: "Scan", prompt: "scan the repo", cwd: "/w", category: "explore" });
  piSession(join(home, ".kbsi/agent/sessions/-a-/2026-07-20T00-00-00-000Z_str-1.jsonl"), "str-1", "/a", ["str prompt"]);
  piSession(join(home, ".senpi/agent/sessions/-b-/2026-07-20T00-00-00-000Z_old-1.jsonl"), "old-1", "/b", ["legacy prompt"]);
  piSession(join(home, ".omp/profiles/work/agent/sessions/-c-/x_omp-1.jsonl"), "omp-1", "/c", ["omp prompt"]);
  piSession(join(dir, "xdg/gjc/sessions/-d-/x_gjc-1.jsonl"), "gjc-1", "/d", ["gjc prompt"]);
  piSession(join(home, ".mitdol/agent/sessions/-e-/x_mit-1.jsonl"), "mit-1", "/e", ["mitdol prompt"]);

  const all = run(["list", "--include-subagents"], { XDG_DATA_HOME: join(dir, "xdg") }).value as Answer;
  expect(ids(all)).toEqual(["gajae-code:gjc-1", "mitdol:mit-1", "numaru:nmr-1", "numaru:w-1", "oh-my-pi:omp-1", "senpi:old-1", "senpi:str-1"]);
  const main = all.results.find((item) => item.id === "nmr-1")!;
  expect(main).toMatchObject({ cwd: "/w", provider: "anthropic", model: "claude-x", first_user_message: "first ask", last_user_message: "last ask", parent_id: null });
  expect(main.usage).toEqual({ input: 10, output: 5, cacheRead: 90, cacheWrite: 0, totalTokens: 105, cost_total: 0.25 });
  expect(main.detail_hint).toBe(`node ${finder} read nmr-1 --platform numaru`);
  expect(all.results.find((item) => item.id === "w-1")).toMatchObject({ parent_id: "graph:run-7:scan", agent: "explore", first_user_message: "Scan\nscan the repo" });

  expect(ids(ok("list", "--platform", "nmr"))).toEqual(["numaru:nmr-1"]);
  expect(ids(ok("list", "--platform", "omp", "--platform", "senpi"))).toEqual(["oh-my-pi:omp-1", "senpi:old-1", "senpi:str-1"]);
  const middle = ok("find", "middle ask", "--platform", "numaru");
  expect(middle.results.map((item) => item.match_reasons)).toEqual([[{ query: "middle ask", platform: "numaru", field: "user_message", snippet: "middle ask" }]]);
});

test("the same session in two homes is told once, the record with a label wins and keeps the prompts of both", () => {
  piSession(join(home, ".kbsi/agent/sessions/-x-/t_shared.jsonl"), "shared", "/new", ["new prompt"], [{ type: "session_meta", payload: { agent_nickname: "Ada", agent_role: "explorer" } }]);
  piSession(join(home, ".pi/agent/sessions/-x-/t_shared.jsonl"), "shared", "/old", ["old prompt", "only here"]);
  const found = ok("list", "--platform", "senpi");
  expect(found.results).toHaveLength(1);
  expect(found.results[0]).toMatchObject({ id: "shared", cwd: "/new", agent: "Ada (explorer)" });
});

const threads =
  "CREATE TABLE threads (id TEXT, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, model_provider TEXT, cwd TEXT, model TEXT, first_user_message TEXT, tokens_used INTEGER, agent_nickname TEXT, agent_role TEXT)";
test("Codex threads link to their parents through the edge table, the source column and the rollout header", () => {
  const codex = join(home, ".codex");
  const spawn = JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: "t-main", agent_nickname: "Tesla", agent_role: "explorer" } } });
  database(
    join(codex, "state_5.sqlite"),
    threads,
    "CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)",
    `INSERT INTO threads VALUES ('t-main', '${codex}/sessions/r-main.jsonl', 1784540000, 1784540100, 'cli', 'openai', '/repo', 'gpt-5', 'fix the build', 99, NULL, NULL)`,
    `INSERT INTO threads VALUES ('t-edge', '/x/edge.jsonl', 1784540010, 1784540020, 'cli', 'openai', '/repo', 'gpt-5', 'edge child', 1, 'Curie', 'worker')`,
    `INSERT INTO threads VALUES ('t-src', '/x/src.jsonl', 1784540030, 1784540040, '${spawn}', 'openai', '/repo', 'gpt-5', 'source child', 1, NULL, NULL)`,
    "INSERT INTO thread_spawn_edges VALUES ('t-main', 't-edge', 'done')",
  );
  lines(join(codex, "sessions/2026/07/20/rollout-2026-07-20T10-00-00-t-main.jsonl"), [
    { type: "session_meta", timestamp: "2026-07-20T10:00:00Z", payload: { id: "t-main", cwd: "/repo", model_provider: "openai", source: "cli" } },
    { type: "response_item", timestamp: "2026-07-20T10:01:00Z", payload: { role: "user", content: [{ type: "input_text", text: "a prompt only the rollout has" }] } },
  ]);
  lines(join(codex, "archived_sessions/rollout-2026-07-19T10-00-00-t-gone.jsonl"), [{ type: "session_meta", timestamp: "2026-07-19T10:00:00Z", payload: { id: "t-gone", cwd: "/old", source: spawn } }]);

  const all = ok("list", "--platform", "codex", "--include-subagents");
  expect(ids(all)).toEqual(["codex:t-edge", "codex:t-gone", "codex:t-main", "codex:t-src"]);
  const by = Object.fromEntries(all.results.map((item) => [item.id, item]));
  expect(by["t-main"]).toMatchObject({ first_user_message: "fix the build", created_at: "2026-07-20T09:33:20.000Z", usage: { total_tokens: 99 }, subagent_count: 3 });
  expect(by["t-edge"]).toMatchObject({ parent_id: "t-main", agent: "Curie (worker)" });
  expect(by["t-src"]).toMatchObject({ parent_id: "t-main", agent: "Tesla (explorer)" });
  expect(by["t-gone"]).toMatchObject({ parent_id: "t-main", agent: "Tesla (explorer)", cwd: "/old" });
  expect(ids(ok("list", "--platform", "codex"))).toEqual(["codex:t-main"]);
  expect(ids(ok("find", "only the rollout", "--platform", "codex"))).toEqual(["codex:t-main"]);

  const read = ok<Read>("read", "t-main", "--platform", "codex");
  expect(read.results[0]!.subagents.map((item) => item.id)).toEqual(["t-gone", "t-edge", "t-src"]);
});

test("an old Codex table without the source columns still lists its threads", () => {
  database(
    join(dir, "store/state_1.sqlite"),
    "CREATE TABLE threads (id TEXT, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, model_provider TEXT, cwd TEXT, model TEXT, first_user_message TEXT, tokens_used INTEGER)",
    "INSERT INTO threads VALUES ('t-old', '/o.jsonl', 100, 200, 'openai', '/work', 'gpt-4', 'old thread', 5)",
  );
  const found = ok("list", "--platform", "codex", "--root", join(dir, "store"));
  expect(found.results).toMatchObject([{ id: "t-old", path: "/o.jsonl", agent: null, parent_id: null }]);
});

test("Claude helpers are children of the folder they sit in; a workflow journal is no session", () => {
  const project = join(home, ".claude/projects/-repo");
  lines(join(project, "s-main.jsonl"), [
    { sessionId: "s-main", cwd: "/repo", timestamp: "2026-07-20T10:00:00Z", type: "user", message: { role: "user", content: "review the parser" } },
    { sessionId: "s-main", timestamp: "2026-07-20T10:01:00Z", type: "assistant", message: { role: "assistant", model: "claude-opus", content: [{ type: "text", text: "ok" }] } },
    { sessionId: "s-main", timestamp: "2026-07-20T10:02:00Z", type: "user", message: { role: "user", content: [{ type: "text", text: "now the lexer too" }] } },
    { sessionId: "s-main", timestamp: "2026-07-20T10:03:00Z", type: "user", message: { role: "user", content: "thanks" } },
  ]);
  lines(join(project, "s-main/subagents/agent-a1.jsonl"), [{ sessionId: "s-main", agentId: "a1", isSidechain: true, cwd: "/repo", timestamp: "2026-07-20T10:01:30Z", message: { role: "user", content: "Find every caller" } }]);
  json(join(project, "s-main/subagents/agent-a1.meta.json"), { agentType: "Explore", description: "Map the callers" });
  lines(join(project, "s-main/subagents/workflows/wf_1/agent-a2.jsonl"), [{ sessionId: "s-main", agentId: "a2", timestamp: "2026-07-20T10:02:30Z", message: { role: "user", content: "write tests" } }]);
  lines(join(project, "s-main/subagents/workflows/wf_1/journal.jsonl"), [{ event: "started" }]);

  const all = ok("list", "--platform", "claude", "--include-subagents");
  expect(ids(all)).toEqual(["claude:a1", "claude:a2", "claude:s-main"]);
  expect(all.results.find((item) => item.id === "a1")).toMatchObject({ parent_id: "s-main", agent: "Explore", first_user_message: "Map the callers\nFind every caller", path: join(project, "s-main/subagents/agent-a1.jsonl") });
  expect(all.results.find((item) => item.id === "s-main")).toMatchObject({ path: join(project, "s-main.jsonl"), model: "claude-opus", subagent_count: 2, last_user_message: "thanks" });

  const lexer = ok("find", "LEXER", "--platform", "claude");
  expect(lexer.results[0]!.match_reasons![0]).toMatchObject({ field: "user_message", snippet: "now the lexer too" });
  const read = ok<Read>("get", "s-ma", "--platform", "claude");
  expect(read.results[0]!.prompts).toEqual({ first_user_message: "review the parser", last_user_message: "thanks" });
  expect(read.results[0]!.events).toHaveLength(4);
  expect(read.results[0]!.subagents.map((item) => item.id)).toEqual(["a1", "a2"]);
  expect(ok<Read>("read", "a1").results[0]!.session.parent_id).toBe("s-main");
});

test("OpenCode is read from its own database first, and from its files under a root", () => {
  const db = database(
    join(dir, "oc/opencode.db"),
    "CREATE TABLE session (id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, cost REAL, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, model TEXT, parent_id TEXT, agent TEXT)",
    `INSERT INTO session VALUES ('ses_p', 'Parent work', '/repo', 1784540000000, 1784540100000, NULL, 0.5, 10, 20, 0, 30, 0, '{"providerID":"anthropic","id":"claude-y"}', NULL, NULL)`,
    "INSERT INTO session VALUES ('ses_c', 'Scan (@explore subagent)', '/repo', 1784540010000, 1784540020000, NULL, 0, 1, 1, 0, 0, 0, NULL, 'ses_p', 'explore')",
    "INSERT INTO session VALUES ('ses_gone', 'archived', '/repo', 1, 2, 3, 0, 0, 0, 0, 0, 0, NULL, NULL, NULL)",
  );
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "opencode"), `#!/bin/sh\n[ "$1" = db ] && echo '${db}'\n`);
  chmodSync(join(bin, "opencode"), 0o755);
  const fromDb = run(["list", "--platform", "opencode", "--include-subagents"], { PATH: `${bin}:${dirname(node)}` }).value as Answer;
  expect(ids(fromDb)).toEqual(["opencode:ses_c", "opencode:ses_p"]);
  expect(fromDb.results.find((item) => item.id === "ses_p")).toMatchObject({ path: "opencode://ses_p", provider: "anthropic", model: "claude-y", usage: { cost_total: 0.5, input: 10, output: 20, reasoning: 0, cacheRead: 30, cacheWrite: 0 }, subagent_count: 1 });
  expect(fromDb.results.find((item) => item.id === "ses_c")).toMatchObject({ parent_id: "ses_p", agent: "explore" });

  const store = join(dir, "files");
  json(join(store, "messages/ses_f/msg_1.json"), { id: "msg_1", sessionID: "ses_f", role: "user", time: { created: 1784540000000 }, model: { providerID: "openai", modelID: "gpt-5" }, path: { cwd: "/files" } });
  json(join(store, "messages/ses_f/msg_2.json"), { id: "msg_2", sessionID: "ses_f", role: "user", time: { created: 1784540060000 } });
  json(join(store, "parts/msg_1/p.json"), { sessionID: "ses_f", text: "open the store" });
  json(join(store, "parts/msg_2/p.json"), { sessionID: "ses_f", text: "close it" });
  json(join(store, "storage/session/hash/ses_k.json"), { id: "ses_k", parentID: "ses_f", agent: "plan", title: "child info", directory: "/files", time: { created: 1784540030000, updated: 1784540040000 } });
  const fromFiles = ok("list", "--platform", "opencode", "--root", store, "--include-subagents");
  expect(fromFiles.results.find((item) => item.id === "ses_f")).toMatchObject({ cwd: "/files", model: "gpt-5", first_user_message: "open the store", last_user_message: "close it", usage: { message_count: 2 }, subagent_count: 1 });
  expect(fromFiles.results.find((item) => item.id === "ses_k")).toMatchObject({ parent_id: "ses_f", agent: "plan" });
});

test("empty variables never make the working folder a store", () => {
  database(join(dir, "state_leak.sqlite"), threads, "INSERT INTO threads VALUES ('leak', '/l.jsonl', 1, 2, 'cli', 'openai', '/w', 'gpt', 'leak', 1, NULL, NULL)");
  lines(join(dir, "Claude/transcripts/leak.jsonl"), [{ type: "user", content: "leak" }]);
  json(join(dir, "storage/session/h/ses_leak.json"), { id: "ses_leak", title: "leak" });
  expect(ok("list")).toEqual({ count: 0, results: [] });
});

test("the smaller stores give their prompts, labels and parents", () => {
  const factory = join(home, ".factory/sessions/-w");
  lines(join(factory, "d1.jsonl"), [
    { type: "session_start", id: "droid-1", cwd: "/w", timestamp: "2026-07-01T00:00:00Z" },
    { timestamp: "2026-07-01T00:01:00Z", message: { role: "user", content: [{ type: "text", text: "<system-reminder>hidden</system-reminder>" }, { type: "text", text: "ship it" }] } },
  ]);
  json(join(factory, "d1.settings.json"), { model: "droid-model", tokenUsage: { input: 7, note: "x" } });
  const aider = join(home, "local-workspaces/app/.aider.chat.history.md");
  mkdirSync(dirname(aider), { recursive: true });
  writeFileSync(aider, "# aider chat started at 2026-07-02 10:00:00\n\n#### rename the module\n\nok\n# aider chat started at 2026-07-03 09:00:00\n#### add docs\n");
  json(join(home, ".kiro/sessions/cli/k1.json"), { session_id: "kiro-1", cwd: "/k", session_state: { rts_model_state: { model_info: { model_id: "kiro-m" } }, conversation_metadata: { user_turn_metadatas: [{}, {}] } } });
  lines(join(home, ".kiro/sessions/cli/k1.jsonl"), [{ kind: "Prompt", data: { content: [{ kind: "text", data: "plan the feature" }, { kind: "image", data: "x" }], meta: { timestamp: 1784540000 } } }]);
  json(join(home, ".kiro/sessions/cli/k2.json"), { session_id: "kiro-empty" });
  const user = join(home, ".aside/u/1");
  lines(join(user, "sessions/2026-07-04_as-main/messages.jsonl"), [
    { role: "user", content: "browse the docs", timestamp: 1784540000000 },
    { role: "assistant", provider: "p", model: "m", usage: { input: 3 }, timestamp: 1784540001000 },
  ]);
  lines(join(user, "sessions/2026-07-04_as-child/messages.jsonl"), [{ role: "user", content: "child task", timestamp: 1784540002000 }]);
  database(
    join(user, "state.db"),
    "CREATE TABLE sessions (id TEXT, parent_id TEXT, title TEXT, cwd TEXT, model TEXT, created_at REAL, updated_at REAL)",
    `INSERT INTO sessions VALUES ('as-main', NULL, 'Main', '/aside', '{"provider":"anthropic","modelId":"c-1"}', 1784540000, 1784540100)`,
    "INSERT INTO sessions VALUES ('as-child', 'as-main', 'Read the changelog', '/aside', NULL, 1784540002, 1784540003)",
  );
  database(join(home, ".cursor/chats/h/c1/store.db"), "CREATE TABLE blobs (data BLOB)");
  const cursor = new Database(join(home, ".cursor/chats/h/c1/store.db"));
  for (const value of [{ role: "user", content: "<user_info>os</user_info>" }, { role: "user", content: "x <user_query> fix the menu </user_query>" }]) cursor.run("INSERT INTO blobs VALUES (?)", [new TextEncoder().encode(JSON.stringify(value))]);
  cursor.close();
  database(
    join(home, ".local/share/crush/crush.db"),
    "CREATE TABLE messages (session_id TEXT, role TEXT, parts TEXT, created_at INTEGER)",
    `INSERT INTO messages VALUES ('cr-1', 'user', '[{"text":"crush it"}]', 1784540000000)`,
    `INSERT INTO messages VALUES ('cr-1', 'assistant', '{"text":"done","model":"cm"}', 1784540001000)`,
    `INSERT INTO messages VALUES ('cr-2', 'assistant', '{"text":"no prompt"}', 1784540002000)`,
  );
  database(join(home, ".hermes/state.db"), "CREATE TABLE other (x TEXT)");

  const all = ok("list", "--include-subagents");
  expect(ids(all)).toEqual(["aider:app-2026-07-02-10-00-00", "aider:app-2026-07-03-09-00-00", "aside:as-child", "aside:as-main", "crush:cr-1", "cursor-cli:c1", "droid:droid-1", "kiro:kiro-1"]);
  const by = Object.fromEntries(all.results.map((item) => [item.id, item]));
  expect(by["droid-1"]).toMatchObject({ first_user_message: "ship it", model: "droid-model", usage: { input: 7 } });
  expect(by["app-2026-07-02-10-00-00"]).toMatchObject({ first_user_message: "rename the module", cwd: dirname(aider) });
  expect(by["kiro-1"]).toMatchObject({ first_user_message: "plan the feature", model: "kiro-m", usage: { turn_count: 2 }, created_at: "2026-07-20T09:33:20.000Z" });
  expect(by["as-main"]).toMatchObject({ cwd: "/aside", provider: "anthropic", model: "c-1", subagent_count: 1, agent: null });
  expect(by["as-child"]).toMatchObject({ parent_id: "as-main", agent: "Read the changelog" });
  expect(by.c1).toMatchObject({ first_user_message: "fix the menu", provider: "cursor", usage: { blob_count: 2 } });
  expect(by["cr-1"]).toMatchObject({ first_user_message: "crush it", model: "cm", usage: { message_count: 2 } });
});

test("filters, limits and several queries behave as promised", () => {
  piSession(join(home, ".numaru/agent/sessions/-a-/t_jan.jsonl"), "jan", "/repo/api", ["deploy the api"]);
  const feb = piSession(join(home, ".numaru/agent/sessions/-b-/t_feb.jsonl"), "feb", "/repo/web", ["fix the token usage"]);
  writeFileSync(feb, readFileSync(feb, "utf8").replaceAll("2026-07-20", "2026-02-03"));
  expect(ids(ok("list", "--from", "2026-07"))).toEqual(["numaru:jan"]);
  expect(ids(ok("list", "--to", "2026-02"))).toEqual(["numaru:feb"]);
  expect(ids(ok("list", "--cwd", "WEB"))).toEqual(["numaru:feb"]);
  expect(ok("list", "--limit", "1").results.map((item) => item.id)).toEqual(["jan"]);
  const both = ok("find", "--query", "deploy", "--query", "token usage", "--query", "nothing at all");
  expect(both.queries!.map((item) => [item.query, item.count])).toEqual([
    ["deploy", 1],
    ["token usage", 1],
    ["nothing at all", 0],
  ]);
  expect(both.results.map((item) => item.id)).toEqual(["jan", "feb"]);
  expect(both.results[0]!.match_reasons!.map((item) => [item.field, item.snippet])).toEqual([
    ["first_user_message", "deploy the api"],
    ["last_user_message", "deploy the api"],
  ]);

  expect(run(["list", "--platform", "numaru,claude"]).error).toContain("one platform per flag");
  expect(run(["list", "--platform", "nothing"]).error).toContain("unknown platform");
  expect(run(["list", "--from", "last week"]).error).toContain("not a date");
  expect(run(["find"]).error).toContain("needs words");
  expect(run(["read"]).error).toContain("at least one session id");
  expect(run(["walk"])).toMatchObject({ code: 2 });
  expect(run([]).output).toStartWith("usage: sessions.mjs list|find|search|read|get");
});

test("only the 2000 newest files of a store are opened", () => {
  const folder = join(home, ".qwen/projects/p/chats");
  for (let index = 0; index < 2003; index++) {
    const path = lines(join(folder, `q${index}.jsonl`), [{ type: "user", content: `prompt ${index}`, timestamp: "2026-07-01T00:00:00Z" }]);
    utimesSync(path, index + 1, index + 1);
  }
  const found = ok("list", "--platform", "qwen", "--limit", "5000");
  expect(found.count).toBe(2000);
  expect(found.results.map((item) => item.id)).not.toContain("q2");
  expect(found.results.map((item) => item.id)).toContain("q3");
}, 30_000);
