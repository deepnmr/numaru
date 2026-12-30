import { isRecord } from "../core/private-files.ts";
import { redactSecrets } from "../core/secrets.ts";

const unavailable = Symbol.for("senpi.oauthRefreshUnavailable");
const refresh = /oauth[ _-]*(?:token[ _-]*)?refresh|refresh(?:ing)? (?:the )?oauth/i;
const transport = /\b(?:408|429|5\d\d|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|timeout|timed out|fetch failed|temporarily unavailable|connection refused/i;
const refused = /\b(?:401|403|invalid_grant|invalid_client|unauthorized|revoked)\b|invalid api.?key|oauth session expired/i;

/** Runtime fallback receives text; profile selection can also see the engine's wrapped errors. */
export function loginFailure(error: unknown): "temporary" | "missing" | "refused" | undefined {
  let oauth = false;
  let transient = false;
  let current = error;
  for (let depth = 0; current != null && depth < 16; depth++) {
    const item = isRecord(current) ? current : undefined;
    if (item && (Reflect.get(item, unavailable) === true || item.name === "OAuthRefreshUnavailableError")) return "temporary";
    const text = typeof current === "string" ? current : `${item?.name} ${item?.message} ${item?.code} ${item?.status}`;
    if (item?.code === "LAYER_MODEL_NOT_FOUND" || /\bno api key (?:found |provided )?for\b|has no credentials|\bno model /i.test(text)) return "missing";
    if (refused.test(text)) return "refused";
    oauth ||= item?.code === "oauth" || refresh.test(text);
    transient ||= transport.test(text) || /OAuthRefreshUnavailableError/i.test(text);
    current = item?.cause;
  }
  return oauth ? (transient ? "temporary" : "refused") : undefined;
}

export const pendingRefresh = Symbol("pending refresh");

/** One retry for an uncertain check. A failed set never counts as an applied model. */
export async function settled(set: () => Promise<void>, pauseMs = 500): Promise<string | typeof pendingRefresh | undefined> {
  for (let attempt = 0; ; attempt++) {
    try {
      await set();
      return undefined;
    } catch (error) {
      const failure = loginFailure(error);
      if (failure === "missing" || failure === "refused") return "";
      if (attempt === 1) {
        if (failure === "temporary") return pendingRefresh;
        const message = error instanceof Error ? error.message : String(error);
        return redactSecrets(message).text.split("\n")[0]?.slice(0, 200) ?? "";
      }
      await new Promise((done) => setTimeout(done, pauseMs));
    }
  }
}
