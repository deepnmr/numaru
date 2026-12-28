import { expect, test } from "bun:test";
import { publicAddress } from "../../src/core/address.ts";
import { htmlText } from "../../src/web/text.ts";
import { responses } from "./support.ts";

test("cross-origin redirects require explicit caller confirmation", async () => {
  const client = responses((url) =>
    url.hostname === "example.com"
      ? {
          status: 302,
          type: "text/plain",
          body: "",
          location: "https://example.org/page",
        }
      : { status: 200, type: "text/plain", body: "done" },
  );
  const options = { maxBytes: 1000, timeoutSeconds: 1 };
  await expect(client("https://example.com", options)).rejects.toThrow(
    "confirmation",
  );
  expect(
    (
      await client("https://example.com", {
        ...options,
        confirmRedirect: async () => true,
      })
    ).body,
  ).toBe("done");
});

test("HTML conversion handles nested labels and incomplete ordinary markup", () => {
  expect(
    htmlText(
      '<a href="/a"><b>Link</b></a><script>discard</script><p>Text',
      "https://example.com",
    ),
  ).toBe("Link (https://example.com/a) Text");
  expect(htmlText("<p>Text<!-- unfinished", "https://example.com")).toBe(
    "Text",
  );
});

test("platform service address is not public", () => {
  expect(publicAddress("168.63.129.16")).toBe(false);
});
