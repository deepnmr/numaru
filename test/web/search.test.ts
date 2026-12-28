import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createWeb } from "../../src/web/index.ts";
import { createClient } from "../../src/web/client.ts";
import { parseSearch } from "../../src/web/search.ts";
import { createFake, text } from "../support/fake-api.ts";
import { fixture } from "./support.ts";

test("a trimmed real provider response is parseable", () => {
  const body = readFileSync(
    new URL("./fixtures/ddg-real.html", import.meta.url),
    "utf8",
  );
  const results = parseSearch(body, "ddg-html", "https://html.duckduckgo.com/");
  expect(results[0]?.url).toBe(
    "https://www.iana.org/domains/root/db/example.html",
  );
});

const html = readFileSync(
  new URL("./fixtures/ddg.html", import.meta.url),
  "utf8",
);
test("documented DDG page yields decoded title, real URL and snippet", () => {
  expect(parseSearch(html, "ddg-html", "https://html.duckduckgo.com/")).toEqual(
    [
      {
        title: "Example & Domain",
        url: "https://example.com/",
        snippet: "A public example.",
      },
    ],
  );
});
test("search defaults to 8, wraps and redacts its result list", async () => {
  const f = fixture(html.repeat(12));
  try {
    const r = await f.call("web_search", { query: "example" });
    expect(r.details).toEqual({ count: 8 });
    expect(text(r)).toContain("Outside content");
    expect(text(r)).toContain("snippet");
  } finally {
    f.dispose();
  }
});
test("provider failures and unrecognized pages are errors, explicit no results succeeds", async () => {
  for (const [body, status, error] of [
    ["changed", 200, true],
    ["down", 503, true],
    ['<div class="no-results">No results found</div>', 200, false],
  ] as const) {
    const f = fixture(body, "text/html", status);
    try {
      expect(
        Boolean((await f.call("web_search", { query: "example" })).isError),
      ).toBe(error);
    } finally {
      f.dispose();
    }
  }
  const f = createFake(
    createWeb(
      createClient({
        resolver: async () => {
          throw new Error("DNS unavailable");
        },
      }),
    ),
  );
  try {
    expect(text(await f.call("web_search", { query: "x" }))).toContain(
      "DNS unavailable",
    );
  } finally {
    f.dispose();
  }
});
test("configured JSON endpoint receives query and format, applies limit and checks address", async () => {
  let seen = "";
  const f = createFake(
    createWeb(
      createClient({
        resolver: async () => [{ address: "8.8.8.8", family: 4 }],
        connector: async (c) => {
          seen = c.url.href;
          return {
            status: 200,
            type: "application/json",
            body: JSON.stringify({
              results: [
                { title: "A", url: "https://example.com", content: "B" },
                { title: "C", url: "https://example.org", content: "D" },
              ],
            }),
          };
        },
      }),
    ),
  );
  try {
    f.setSettings("web", {
      search: {
        endpoint: "https://search.example/search",
        format: "searxng-json",
      },
    });
    expect(
      (await f.call("web_search", { query: "two words", limit: 1 })).details,
    ).toEqual({ count: 1 });
    expect(seen).toContain("q=two+words");
    expect(seen).toContain("format=json");
    f.setSettings("web", {
      search: { endpoint: "http://127.0.0.1", format: "searxng-json" },
    });
    expect((await f.call("web_search", { query: "x" })).isError).toBe(true);
  } finally {
    f.dispose();
  }
});
test("malformed JSON and malformed nonempty result arrays fail", () => {
  for (const body of ["no", "{}", '{"results":[{}]}'])
    expect(() =>
      parseSearch(body, "searxng-json", "https://example.com"),
    ).toThrow();
});
