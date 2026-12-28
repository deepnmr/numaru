import { attribute, decode, htmlText, htmlTokens } from "./text.ts";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}
function target(href: string, base: string): string | undefined {
  try {
    let url = new URL(decode(href), base);
    const real = url.searchParams.get("uddg");
    if (real) url = new URL(real);
    return ["http:", "https:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export function parseSearch(
  body: string,
  format: "ddg-html" | "searxng-json",
  base: string,
): SearchResult[] {
  const results: SearchResult[] = [];
  if (format === "searxng-json") {
    const data: unknown = JSON.parse(body);
    if (
      typeof data !== "object" ||
      data === null ||
      !("results" in data) ||
      !Array.isArray(data.results)
    )
      throw new Error("search provider JSON has no results array");
    for (const item of data.results as unknown[]) {
      if (typeof item !== "object" || item === null) continue;
      const row = item as Record<string, unknown>;
      const url =
        typeof row.url === "string" ? target(row.url, base) : undefined;
      if (url && typeof row.title === "string")
        results.push({
          title: htmlText(row.title, base),
          url,
          snippet:
            typeof row.content === "string" ? htmlText(row.content, base) : "",
        });
    }
    if (data.results.length && !results.length)
      throw new Error("search provider results could not be parsed");
    return results;
  }
  let current: SearchResult | undefined;
  let capture: "title" | "snippet" | undefined;
  for (const token of htmlTokens(body)) {
    if (token.startsWith("<")) {
      const classes = (attribute(token, "class") ?? "").split(/\s+/);
      if (/^<a\b/i.test(token) && classes.includes("result__a")) {
        const url = target(attribute(token, "href") ?? "", base);
        current = url ? { title: "", url, snippet: "" } : undefined;
        if (current) results.push(current);
        capture = "title";
      } else if (classes.includes("result__snippet")) capture = "snippet";
      else if (/^<\/(?:a|div|span)\s*>/i.test(token)) capture = undefined;
    } else if (current && capture) current[capture] += decode(token);
  }
  for (const result of results) {
    result.title = result.title.replace(/\s+/g, " ").trim();
    result.snippet = result.snippet.replace(/\s+/g, " ").trim();
  }
  if (
    !results.length &&
    !/class=["'][^"']*no-results|No results found|No more results/i.test(body)
  )
    throw new Error(
      "search provider page could not be parsed (no recognizable results)",
    );
  return results;
}
