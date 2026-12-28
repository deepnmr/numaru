import { check } from "../../e2e/lib.mjs";

export default async (world) => {
  world.script([
    {
      match: "^search$",
      toolCalls: [
        { name: "web_search", arguments: { query: "example domain iana" } },
      ],
    },
    {
      match: "^fetch$",
      toolCalls: [
        { name: "web_fetch", arguments: { url: "https://example.com/" } },
      ],
    },
  ]);
  const search = await world.ask("search");
  check(
    search.code === 0 && /"url":\s*"https?:\/\//.test(search.answer),
    `real search failed: ${search.answer || search.stderr}`,
  );
  const fetch = await world.ask("fetch");
  check(
    fetch.code === 0 && fetch.answer.includes("Example Domain"),
    `real fetch failed: ${fetch.answer || fetch.stderr}`,
  );
};
