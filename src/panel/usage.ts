// How much of a subscription is used up. This is the only part of the panel that reads a login and leaves the computer,
// so it is off until the user turns it on. The numbers belong to the account and not to a session: all sessions share one
// file with them, and with the time before which nobody asks again.
import { randomUUID } from "node:crypto";
import { storedLogin } from "../core/logins.ts";
import { isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";

const hour = 3_600_000;
const requestMs = 10_000;
/** A session that has announced a request is given this long to finish it. */
const claimMs = 30_000;
const longestPause = hour;
/** A stored value that is shorter is no access token, and asking with it would only bring a long ban. */
const shortestToken = 40;

export interface Quota {
  label: string;
  /** 0 to 100. */
  percent: number;
  resetsAt?: number | undefined;
  lengthMs?: number | undefined;
}
export interface UsageEntry {
  windows: Quota[];
  updatedAt?: number | undefined;
  error?: string | undefined;
  retryAt?: number | undefined;
}
interface Cache {
  entries: Record<string, UsageEntry>;
  claims: Record<string, { at: number; token: string }>;
}
interface Source {
  provider: string;
  url: string;
  /** The vendor's numbers do not change faster than this. */
  freshMs: number;
  headers(token: string): Record<string, string>;
  parse(answer: unknown): Quota[];
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const time = (value: unknown) => (typeof value === "string" ? number(Date.parse(value)) : undefined);

export function parseClaude(answer: unknown): Quota[] {
  if (!isRecord(answer)) return [];
  const windows = list(answer.limits).flatMap((limit): Quota[] => {
    const percent = isRecord(limit) ? number(limit.percent) : undefined;
    if (!isRecord(limit) || percent === undefined) return [];
    const model = isRecord(limit.scope) && isRecord(limit.scope.model) ? limit.scope.model.display_name : undefined;
    const label = limit.kind === "session" ? "5h" : limit.kind === "weekly_all" ? "7d" : typeof model === "string" && model ? model : "7d*";
    return [{ label, percent, resetsAt: time(limit.resets_at), lengthMs: limit.kind === "session" ? 5 * hour : 168 * hour }];
  });
  if (windows.length > 0) return windows;
  // The older form of the answer.
  return ([["five_hour", "5h", 5], ["seven_day", "7d", 168]] as const).flatMap(([key, label, hours]) => {
    const part = answer[key];
    const percent = isRecord(part) ? number(part.utilization) : undefined;
    return isRecord(part) && percent !== undefined ? [{ label, percent, resetsAt: time(part.resets_at), lengthMs: hours * hour }] : [];
  });
}
export function parseCodex(answer: unknown): Quota[] {
  const limits = isRecord(answer) && isRecord(answer.rate_limit) ? answer.rate_limit : {};
  return [limits.primary_window, limits.secondary_window].flatMap((part) => {
    const percent = isRecord(part) ? number(part.used_percent) : undefined;
    if (!isRecord(part) || percent === undefined) return [];
    const seconds = number(part.limit_window_seconds);
    const reset = number(part.reset_at);
    const hours = seconds === undefined ? undefined : Math.round(seconds / 3600);
    return [{ label: hours === undefined ? "window" : hours === 168 ? "7d" : `${hours}h`, percent, resetsAt: reset && reset * 1000, lengthMs: seconds && seconds * 1000 }];
  });
}
/** The account stands inside the token. Without it the endpoint takes the account the token was made for. */
export function codexAccount(token: string): string | undefined {
  try {
    const claims: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    const auth = isRecord(claims) ? claims["https://api.openai.com/auth"] : undefined;
    return isRecord(auth) && typeof auth.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined;
  } catch {
    return undefined;
  }
}

export const sources: Readonly<Record<string, Source>> = {
  claude: { provider: "anthropic", url: "https://api.anthropic.com/api/oauth/usage", freshMs: 300_000, headers: () => ({}), parse: parseClaude },
  codex: {
    provider: "openai-codex",
    url: "https://chatgpt.com/backend-api/wham/usage",
    freshMs: 150_000,
    headers(token): Record<string, string> {
      const account = codexAccount(token);
      return account ? { "ChatGPT-Account-Id": account } : {};
    },
    parse: parseCodex,
  },
};

/** What the shared file holds, without anything another version or a broken write may have left in it. */
export function readCache(path: string): Cache {
  const cache: Cache = { entries: {}, claims: {} };
  let saved: unknown;
  try {
    saved = readJsonFile(path);
  } catch {
    return cache;
  }
  if (!isRecord(saved)) return cache;
  for (const name of Object.keys(sources)) {
    const entry = isRecord(saved.entries) ? saved.entries[name] : undefined;
    if (isRecord(entry))
      cache.entries[name] = {
        windows: list(entry.windows).filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.label === "string" && number(item.percent) !== undefined)
          .map(({ label, percent, resetsAt, lengthMs }) => ({ label: String(label), percent: Number(percent), resetsAt: number(resetsAt), lengthMs: number(lengthMs) })),
        updatedAt: number(entry.updatedAt),
        error: typeof entry.error === "string" ? entry.error : undefined,
        retryAt: number(entry.retryAt),
      };
    const claim = isRecord(saved.claims) ? saved.claims[name] : undefined;
    if (isRecord(claim) && number(claim.at) !== undefined && typeof claim.token === "string") cache.claims[name] = { at: Number(claim.at), token: claim.token };
  }
  return cache;
}

export type UsageFetch = (url: string, init: RequestInit) => Promise<Response>;

function pauseOf(response: Response, pollMs: number, now: number): number {
  const header = response.headers.get("retry-after");
  const seconds = Number(header ?? Number.NaN);
  const wanted = Number.isNaN(seconds) ? Date.parse(header ?? "") - now : seconds * 1000;
  return Math.min(longestPause, wanted > 0 ? wanted : response.status === 429 ? pollMs : 2 * pollMs);
}

export interface UsageOptions {
  agentDir: string;
  path: string;
  pollMs: number;
  onChange(): void;
  fetcher?: UsageFetch;
  now?: () => number;
}

export function createUsage({ agentDir, path, pollMs, onChange, fetcher = (url, init) => fetch(url, init), now = Date.now }: UsageOptions) {
  let shown: Record<string, UsageEntry> = {};
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  const stopped = new AbortController();

  function publish(entries: Record<string, UsageEntry>): void {
    if (stopped.signal.aborted || JSON.stringify(entries) === JSON.stringify(shown)) return;
    shown = entries;
    onChange();
  }
  async function request({ provider, url, headers, parse }: Source, before: UsageEntry | undefined): Promise<UsageEntry> {
    const failed = (error: string, pause: number): UsageEntry => ({ windows: before?.windows ?? [], updatedAt: before?.updatedAt, error, retryAt: now() + pause });
    const token = storedLogin(agentDir, provider)?.access;
    if (typeof token !== "string" || token.length < shortestToken) return failed("login does not work, use /login", 5 * pollMs);
    try {
      const response = await fetcher(url, {
        headers: { accept: "application/json", authorization: `Bearer ${token}`, ...headers(token) },
        // A redirect would carry the token to another address.
        redirect: "error",
        signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(requestMs)]),
      });
      if (response.ok) return { windows: parse(await response.json()), updatedAt: now() };
      const { status } = response;
      return failed(status === 401 || status === 403 ? "login has run out, use /login" : status === 429 ? "asked too often" : `HTTP ${status}`, pauseOf(response, pollMs, now()));
    } catch (error) {
      return failed(error instanceof Error && error.name === "TimeoutError" ? "no answer" : "not reachable", 2 * pollMs);
    }
  }
  /** Asks for what is out of date and what no other session is asking for. */
  async function poll(): Promise<void> {
    if (busy || stopped.signal.aborted) return;
    busy = true;
    try {
      const names = Object.keys(sources).filter((name) => storedLogin(agentDir, sources[name]!.provider)?.type === "oauth");
      const only = (entries: Record<string, UsageEntry>) => Object.fromEntries(Object.entries(entries).filter(([name]) => names.includes(name)));
      const cache = readCache(path);
      publish(only(cache.entries));
      const at = now();
      const due = names.filter((name) => {
        const { updatedAt = 0, retryAt = 0 } = cache.entries[name] ?? {};
        return retryAt <= at && at - updatedAt >= Math.max(sources[name]!.freshMs, pollMs) && at - (cache.claims[name]?.at ?? 0) >= claimMs;
      });
      if (due.length === 0) return;
      const token = randomUUID();
      for (const name of due) cache.claims[name] = { at, token };
      writePrivateFile(path, JSON.stringify(cache));
      // Two sessions may write at the same moment. The later one has the file, and asks.
      const mine = due.filter((name) => readCache(path).claims[name]?.token === token);
      const answers = await Promise.all(mine.map(async (name) => [name, await request(sources[name]!, cache.entries[name])] as const));
      if (stopped.signal.aborted) return;
      const latest = readCache(path);
      for (const [name, entry] of answers) {
        if (latest.claims[name]?.token !== token) continue;
        latest.entries[name] = entry;
        delete latest.claims[name];
      }
      writePrivateFile(path, JSON.stringify(latest));
      publish(only(latest.entries));
    } catch {
      // A full disk must not disturb the session; the next round tries again.
    } finally {
      busy = false;
    }
  }
  return {
    entries: () => shown,
    poll,
    start(): void {
      void poll();
      timer = setInterval(() => void poll(), pollMs);
      timer.unref();
    },
    stop(): void {
      stopped.abort();
      clearInterval(timer);
    },
  };
}
