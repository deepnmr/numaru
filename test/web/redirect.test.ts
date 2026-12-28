import { expect, test } from "bun:test";
import { responses } from "./support.ts";

const opts = { maxBytes: 10000, timeoutSeconds: 1 };
test("each redirect is checked and private destinations never connect", async () => {
  let calls = 0;
  const client = responses(() => {
    calls++;
    return {
      status: 302,
      type: "text/plain",
      body: "",
      location: "http://127.0.0.1/",
    };
  });
  await expect(client("http://example.com", opts)).rejects.toThrow(
    "non-public",
  );
  expect(calls).toBe(1);
});
test("refuses HTTPS downgrade", async () => {
  await expect(
    responses(() => ({
      status: 302,
      type: "text/plain",
      body: "",
      location: "http://example.com",
    }))("https://example.com", opts),
  ).rejects.toThrow("downgrade");
});
test("allows five checked relative redirects and refuses a sixth", async () => {
  for (const count of [5, 6]) {
    let calls = 0;
    const c = responses((url) => {
      calls++;
      const n = Number(url.pathname.slice(1) || 0);
      return n < count
        ? { status: 302, type: "text/plain", body: "", location: `/${n + 1}` }
        : { status: 200, type: "text/plain", body: "done" };
    });
    if (count === 5)
      expect((await c("https://example.com/0", opts)).body).toBe("done");
    else
      await expect(c("https://example.com/0", opts)).rejects.toThrow("5 hops");
    expect(calls).toBe(6);
  }
});
