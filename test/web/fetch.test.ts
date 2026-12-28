import { expect, test } from "bun:test";
import { createWeb } from "../../src/web/index.ts";
import { createFake, text } from "../support/fake-api.ts";
import { fixture, local } from "./support.ts";

test("GET converts HTML, removes active blocks, decodes entities and retains links", async () => {
  const f = fixture(
    '<script>bad</script><style>bad</style><noscript>bad</noscript><svg>bad</svg><h1>Hello &amp; &#x41;</h1><a href="/x">Link</a>',
  );
  try {
    const r = await f.call("web_fetch", { url: "https://example.com" });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toContain("Hello & A Link (https://example.com/x)");
    expect(text(r)).not.toContain("bad");
  } finally {
    f.dispose();
  }
});
test("default output cap is 20000 with the cut count and optional bounds", async () => {
  const f = fixture("a".repeat(21000), "text/plain");
  try {
    const r = await f.call("web_fetch", { url: "https://example.com" });
    expect(text(r)).toContain("Cut 1000 characters");
    expect(
      text(
        await f.call("web_fetch", {
          url: "https://example.com",
          maxChars: 1000,
        }),
      ),
    ).toContain("Cut 20000 characters");
    expect(
      (await f.call("web_fetch", { url: "https://example.com", maxChars: 999 }))
        .isError,
    ).toBe(true);
  } finally {
    f.dispose();
  }
});
test("GET uses a pinned address, original Host and numaru user agent", async () => {
  let host = "",
    agent = "",
    method = "";
  const s = await local((req, res) => {
    host = req.headers.host ?? "";
    agent = req.headers["user-agent"] ?? "";
    method = req.method ?? "";
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  });
  const f = createFake(createWeb(s.client));
  try {
    const r = await f.call("web_fetch", { url: s.url });
    expect(r.isError).toBeUndefined();
    expect(host).toBe(new URL(s.url).host);
    expect(agent).toBe("numaru");
    expect(method).toBe("GET");
  } finally {
    f.dispose();
    await s.close();
  }
});
test("body byte cap aborts a real response", async () => {
  const s = await local((_req, res) => {
    res.setHeader("Content-Type", "text/plain");
    res.end("x".repeat(2000));
  });
  const f = createFake(createWeb(s.client));
  try {
    f.setSettings("web", { maxBytes: 1000 });
    expect(text(await f.call("web_fetch", { url: s.url }))).toContain(
      "maxBytes",
    );
  } finally {
    f.dispose();
    await s.close();
  }
});
test("timeout ends a response which never finishes", async () => {
  const s = await local(() => {});
  const f = createFake(createWeb(s.client));
  try {
    f.setSettings("web", { timeoutSeconds: 0.02 });
    expect((await f.call("web_fetch", { url: s.url })).isError).toBe(true);
  } finally {
    f.dispose();
    await s.close();
  }
});
test("rejects HTTP errors and binary content", async () => {
  for (const [type, status] of [
    ["image/png", 200],
    ["text/plain", 404],
  ] as const) {
    const f = fixture("x", type, status);
    try {
      expect(
        (await f.call("web_fetch", { url: "https://example.com" })).isError,
      ).toBe(true);
    } finally {
      f.dispose();
    }
  }
});
