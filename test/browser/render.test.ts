import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixture, data, url } from "./support.ts";
import { createServer } from "node:http";

test("screenshots and HTML text or file render return private PNG image parts", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", { op: "open", url });
    const htmlFile = join(fake.home, "input.html");
    writeFileSync(htmlFile, "<h1>Rendered</h1>");
    for (const [name, args] of [
      ["browser", { op: "screenshot" }],
      ["html_render", { html: "<h1>Rendered</h1>", width: 400, height: 200 }],
      ["html_render", { path: htmlFile }],
    ] as const) {
      const result = await fake.call(name, args);
      expect(result.isError).not.toBe(true);
      const path = data(result).path!;
      expect(dirname(realpathSync(path))).toBe(join(realpathSync(fake.home), ".numaru", "screenshots"));
      const bytes = readFileSync(path);
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.length).toBeGreaterThan(100);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(
        result.content.some(
          (part) =>
            part.type === "image" && part.data === bytes.toString("base64"),
        ),
      ).toBe(true);
    }
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});

test("HTML render blocks network even when browser engine is ego", async () => {
  const fake = fixture();
  fake.setSettings("browser", { engine: "ego" });
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end("unexpected");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing server port");
    const result = await fake.call("html_render", {
      html: `<img src="http://127.0.0.1:${address.port}/secret"><h1>Offline</h1>`,
    });
    expect(result.isError).not.toBe(true);
    expect(data(result).engine).toBe("playwright");
    expect(requests).toBe(0);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("two renders at once share one browser", async () => {
  const fake = fixture();
  try {
    const results = await Promise.all(["one", "two"].map((word) => fake.call("html_render", { html: `<h1>${word}</h1>`, width: 300, height: 100 })));
    for (const result of results) expect(result.isError).not.toBe(true);
    expect(fake.emitted.filter((event) => event.name === "browser_loaded")).toHaveLength(1);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
