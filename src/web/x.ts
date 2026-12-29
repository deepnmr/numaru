// Searches posts on X through the search that xAI runs on its servers. One call of the tool is one search.
import { join } from "node:path";
import { textResult, type FeatureModule, type ToolResult } from "../contract.ts";
import { storedLogin } from "../core/logins.ts";
import { isRecord } from "../core/private-files.ts";
import type { SkillsService } from "../services.ts";
import { wrap } from "./text.ts";

export const xEndpoint = "https://api.x.ai/v1/responses";
const deadlineMs = 60_000;
const maxOutputTokens = 4000;
const maxAnswerBytes = 4 * 1024 * 1024;
const modelVariable = "NUMARU_X_SEARCH_MODEL";
/** For tests: an address on this computer that stands in for xAI. Any other address is refused. */
const endpointVariable = "NUMARU_X_SEARCH_URL";

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

class XError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** The xAI login the engine has stored, before the key variable, as the engine itself goes about it. */
export function xaiCredential(agentDir: string, env: Env, now = Date.now()): { bearer: string } | { problem: string } | undefined {
  const entry = storedLogin(agentDir, "xai");
  if (entry?.type === "oauth") {
    if (typeof entry.access !== "string" || entry.access === "") return { problem: "The stored xAI login is damaged; use /login." };
    // Only the engine may renew it: a second program doing so would make the stored one invalid.
    if (typeof entry.expires === "number" && entry.expires <= now) return { problem: "The xAI login has run out. Use a model of xAI once, or /login, to renew it." };
    return { bearer: entry.access };
  }
  if (entry?.type === "api_key") {
    const key = typeof entry.key === "string" ? entry.key.trim() : "";
    const variable = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(key)?.[1];
    const value = variable ? env[variable]?.trim() : key;
    if (!value || value.startsWith("!")) return { problem: "The stored xAI key is not plain text. Set XAI_API_KEY and remove the stored one, or use /login." };
    return { bearer: value };
  }
  const key = env.XAI_API_KEY?.trim();
  return key ? { bearer: key } : undefined;
}

const handles = { type: "array", minItems: 1, maxItems: 20, uniqueItems: true, items: { type: "string", pattern: "^[A-Za-z0-9_]{1,15}$" } };
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const parameters = {
  type: "object",
  additionalProperties: false,
  required: ["query"],
  properties: {
    query: { type: "string", minLength: 1, maxLength: 2000, description: "Operators such as from:, since:, filter:links and lang: work inside it" },
    from_date: { ...date, description: "First day, YYYY-MM-DD" },
    to_date: { ...date, description: "Last day, YYYY-MM-DD" },
    allowed_x_handles: { ...handles, description: "Only these accounts, without @; not together with excluded_x_handles" },
    excluded_x_handles: { ...handles, description: "Not these accounts" },
    mode: { type: "string", enum: ["latest", "top"], description: "Default latest" },
    max_results: { type: "integer", minimum: 1, maximum: 30, description: "Default 10" },
    enable_image_understanding: { type: "boolean" },
    enable_video_understanding: { type: "boolean" },
  },
};

function isDay(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** What the schema cannot say. */
export function checkRequest(args: Record<string, unknown>): void {
  if (typeof args.query !== "string" || args.query.trim() === "") throw new XError("INVALID_PARAMS", "query must not be blank");
  if (args.allowed_x_handles !== undefined && args.excluded_x_handles !== undefined)
    throw new XError("INVALID_FILTERS", "allowed_x_handles and excluded_x_handles exclude each other");
  for (const key of ["allowed_x_handles", "excluded_x_handles"])
    if (Array.isArray(args[key]) && args[key].length > 20) throw new XError("TOO_MANY_HANDLES", `${key} takes at most 20 accounts`);
  for (const key of ["from_date", "to_date"])
    if (args[key] !== undefined && !(typeof args[key] === "string" && isDay(args[key]))) throw new XError("INVALID_DATE", `${key} is not a day of the calendar (YYYY-MM-DD)`);
  if (args.from_date !== undefined && args.to_date !== undefined && String(args.from_date) > String(args.to_date))
    throw new XError("INVALID_DATE_RANGE", "from_date is after to_date");
}

export function requestBody(args: Record<string, unknown>, model: string): Record<string, unknown> {
  const { query, mode = "latest", max_results: limit = 10, ...filters } = args;
  const range = [filters.from_date && `since:${String(filters.from_date)}`, filters.to_date && `until:${String(filters.to_date)}`].filter(Boolean);
  return {
    model,
    input: [
      {
        role: "user",
        content: [
          `Call x_search once, as x_keyword_search in ${mode === "top" ? "Top" : "Latest"} mode, with this query and nothing changed:`,
          [query, ...range].join(" "),
          `Then list at most ${String(limit)} of the posts it found. One line each: the address of the post, " - ", what it says in one sentence, and in brackets the @handle and the date (YYYY-MM-DD). Write nothing else.`,
        ].join("\n"),
      },
    ],
    tools: [{ type: "x_search", ...filters }],
    // One turn without parallel calls is what holds a call of this tool to one paid search.
    tool_choice: "required",
    max_turns: 1,
    parallel_tool_calls: false,
    max_output_tokens: maxOutputTokens,
    store: false,
  };
}

interface Post {
  url: string;
  title: string | undefined;
  text: string;
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const address = /https?:\/\/(?:www\.)?x\.com\/\w+\/status\/(\d{1,30})/;

export function readAnswer(answer: unknown, limit: number): { posts: Post[]; queries: string[]; searches: number } {
  const whole = isRecord(answer) ? answer : {};
  const output = list(whole.output).filter(isRecord);
  const parts = output.filter((item) => item.type === "message").flatMap((item) => list(item.content).filter(isRecord));
  const lines = parts.flatMap((part) => (typeof part.text === "string" ? part.text.split("\n") : []));
  const posts = new Map<string, Post>();
  const add = (value: unknown, title?: unknown) => {
    const match = typeof value === "string" ? address.exec(value) : null;
    if (!match || posts.has(match[1]!)) return;
    const mine = new RegExp(`/status/${match[1]}(?!\\d)`);
    posts.set(match[1]!, {
      url: match[0],
      // xAI often gives the number of the source for a title.
      title: typeof title === "string" && !/^(?:\d*$|https?:)/.test(title) ? title : undefined,
      text: lines.find((line) => mine.test(line))?.trim() ?? "",
    });
  };
  for (const note of parts.flatMap((part) => list(part.annotations)).filter(isRecord)) if (note.type === "url_citation") add(note.url, note.title);
  for (const line of lines) for (const match of line.matchAll(new RegExp(address, "g"))) add(match[0]);
  for (const cited of list(whole.citations)) add(cited);

  const queries = output.flatMap((item) => {
    if (item.type !== "custom_tool_call" && item.type !== "x_search_call") return [];
    if (!/^x_(?:keyword_search|semantic_search|user_search|thread_fetch)$/.test(String(item.name))) return [];
    try {
      const input: unknown = JSON.parse(String(item.input));
      return isRecord(input) ? [Object.entries(input).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`).join(" ")] : [];
    } catch {
      return [];
    }
  });
  const used = isRecord(whole.usage) && isRecord(whole.usage.server_side_tool_usage_details) ? whole.usage.server_side_tool_usage_details.x_search_calls : 0;
  return { posts: [...posts.values()].slice(0, limit), queries, searches: typeof used === "number" ? used : 0 };
}

async function bodyText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.length;
    if (size > maxAnswerBytes) {
      await reader?.cancel();
      throw new XError("PROTOCOL", "The answer of xAI is too large");
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function ask(fetcher: Fetch, url: string, bearer: string, body: unknown, signal: AbortSignal | undefined, limitMs = deadlineMs): Promise<unknown> {
  const deadline = AbortSignal.timeout(limitMs);
  try {
    const response = await fetcher(url, {
      method: "POST",
      // A redirect would carry the key to another address.
      redirect: "error",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (response.status === 401 || response.status === 403) throw new XError("AUTH", "xAI refused the login");
    if (response.status === 429) {
      const wait = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
      throw new XError("RATE_LIMITED", `xAI limits the requests at the moment${wait >= 0 ? `; try again after ${wait} seconds` : ""}`);
    }
    if (!response.ok) throw new XError("UPSTREAM", `xAI answered with HTTP ${response.status}`);
    const text = await bodyText(response);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new XError("PROTOCOL", "The answer of xAI is not JSON");
    }
  } catch (error) {
    if (error instanceof XError) throw error;
    if (signal?.aborted) throw new XError("UPSTREAM", "The search was cancelled");
    if (deadline.aborted) throw new XError("TIMEOUT", `xAI did not answer within ${limitMs / 1000} seconds`);
    throw new XError("UPSTREAM", error instanceof Error ? error.message : String(error));
  }
}

function endpoint(env: Env): string {
  const given = env[endpointVariable];
  return given && /^http:\/\/127\.0\.0\.1:\d+\//.test(given) ? given : xEndpoint;
}

/** Environment and network are replaced only in tests. */
export function createXSearch(env: Env = process.env, fetcher: Fetch = (url, init) => fetch(url, init)): FeatureModule {
  return {
    name: "xsearch",
    settings: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { model: { type: "string", minLength: 1, maxLength: 200, description: "Model of xAI that carries out x_search. The tool exists only while xAI is connected" } },
      },
      defaults: { model: "grok-4.20-0309-non-reasoning" },
    },
    setup(api, shared) {
      if (!xaiCredential(shared.agentDir(), env)) return;
      const failed = (code: string, message: string): ToolResult => textResult(`x_search error [${code}]: ${message}`, { code }, true);
      api.registerTool({
        name: "x_search",
        label: "Search X posts",
        description:
          "Search posts on X (Twitter) through xAI. Every call is a paid search. For anything recent set from_date, starting with yesterday; name trusted accounts in allowed_x_handles; run two or three narrow searches (by account, by keyword) instead of one broad one. Returns addresses of posts with one line each and the queries that were run. Read the x-search skill first.",
        parameters,
        async execute(args, context) {
          try {
            checkRequest(args);
            const login = xaiCredential(shared.agentDir(), env);
            if (!login) return failed("AUTH", "xAI is not connected. Use /login, or set XAI_API_KEY.");
            if ("problem" in login) return failed("AUTH", login.problem);
            const model = env[modelVariable]?.trim() || shared.settings<{ model: string }>("xsearch").model;
            const answer = await ask(fetcher, endpoint(env), login.bearer, requestBody(args, model), context.signal);
            const { posts, queries, searches } = readAnswer(answer, Number(args.max_results ?? 10));
            const text = [
              posts.length === 0 ? "No post matches." : `${posts.length} posts`,
              ...posts.map(({ url, title, text: line }, i) => [`[${i + 1}] ${url}`, title, line].filter(Boolean).join("\n")),
              ...(queries.length > 0 ? [`Queries run: ${queries.join(" | ")}`] : []),
            ].join("\n\n");
            return textResult(wrap(text, shared), { posts, queries, searches });
          } catch (error) {
            return error instanceof XError ? failed(error.code, error.message) : failed("UPSTREAM", String(error));
          }
        },
      });
      // Offered only here, so that nobody without xAI pays for its line in the list of skills.
      api.on("resources_discover", (event) => {
        if (shared.settings<{ disabled?: string[] }>("skills").disabled?.includes("x-search")) return undefined;
        const taken = shared.hasService("skills") && shared.service<SkillsService>("skills").list(event.cwd).some((skill) => skill.name === "x-search");
        return taken ? undefined : { skillPaths: [join(api.layer.dir, "src", "web", "x-search", "SKILL.md")] };
      });
    },
  };
}
export const xsearch: FeatureModule = createXSearch();
