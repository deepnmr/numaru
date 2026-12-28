import { request as httpRequest, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { checkAddress, type Resolver } from "../core/address.ts";

export interface ResponseData {
  status: number;
  type: string;
  location?: string;
  body: string;
}
export type Connector = (
  checked: Awaited<ReturnType<typeof checkAddress>>,
  options: { maxBytes: number; signal: AbortSignal },
) => Promise<ResponseData>;
export const connect: Connector = (checked, options) =>
  new Promise((resolve, reject) => {
    const { url, address, family } = checked;
    const settings: RequestOptions & { autoSelectFamily: boolean } = {
      method: "GET",
      headers: {
        "User-Agent": "numaru",
        Accept:
          "text/*, application/json, application/xml, application/xhtml+xml",
      },
      agent: false,
      autoSelectFamily: false,
      signal: options.signal,
      lookup: (_hostname, _options, callback) =>
        callback(null, address, family),
    };
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      settings,
      (res) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > options.maxBytes) {
            res.destroy(
              new Error(`response exceeds maxBytes (${options.maxBytes})`),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            type: res.headers["content-type"] ?? "",
            ...(res.headers.location ? { location: res.headers.location } : {}),
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });

export function createClient(
  deps: {
    resolver?: Resolver;
    connector?: Connector;
    allowTestAddress?: (ip: string) => boolean;
  } = {},
) {
  return async (
    input: string,
    options: {
      maxBytes: number;
      timeoutSeconds: number;
      signal?: AbortSignal;
      confirmRedirect?: (url: string) => Promise<boolean>;
    },
  ) => {
    const signal = AbortSignal.any([
      AbortSignal.timeout(options.timeoutSeconds * 1000),
      ...(options.signal ? [options.signal] : []),
    ]);
    let current = input;
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted();
      const checked = await checkAddress(
        current,
        deps.resolver,
        deps.allowTestAddress,
      );
      const response = await (deps.connector ?? connect)(checked, {
        maxBytes: options.maxBytes,
        signal,
      });
      if (response.status >= 300 && response.status < 400) {
        if (!response.location) throw new Error("redirect has no Location");
        if (hop === 5) throw new Error("redirect limit is 5 hops");
        const next = new URL(response.location, checked.url);
        if (checked.url.protocol === "https:" && next.protocol === "http:")
          throw new Error("refused: https to http downgrade");
        if (next.origin !== checked.url.origin) {
          // Keep address validation independent from the caller's permission decision.
          await checkAddress(next.href, deps.resolver, deps.allowTestAddress);
          if (
            !options.confirmRedirect ||
            !(await options.confirmRedirect(next.href))
          )
            throw new Error(
              "refused: cross-origin redirect requires confirmation",
            );
        }
        current = next.href;
        continue;
      }
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      if (
        !/^(text\/[^;]+|application\/(json|xml|xhtml\+xml))(?:\s*;|$)/i.test(
          response.type,
        )
      )
        throw new Error(`unsupported content type: ${response.type}`);
      return { ...response, url: checked.url.href };
    }
    throw new Error("redirect limit");
  };
}
