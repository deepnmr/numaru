import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserExecutable } from "../browser/support.ts";

// The skill scripts take NUMARU_BROWSER, as a user may; tests give them the same browser as every other browser test.
process.env.NUMARU_BROWSER ??= browserExecutable();

const skill = fileURLToPath(new URL("../../skills/browser/", import.meta.url));
const owned = join(skill, "scripts", "owned.mjs");
const doctor = join(skill, "scripts", "doctor.mjs");
const nodeBin = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const texts = new Map([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...readdirSync(join(skill, "references")).map((name) => [name, readFileSync(join(skill, "references", name), "utf8")] as const)]);

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-browser-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function node(source: string, env: Record<string, string> = {}) {
  const file = join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, source);
  const done = spawnSync("node", [file], { encoding: "utf8", cwd: dir, env: { ...process.env, TMPDIR: dir, ...env }, timeout: 60_000 });
  if (done.status !== 0) throw new Error(`node failed (${done.status}): ${done.stderr}\n${done.stdout}`);
  return JSON.parse(done.stdout) as Record<string, unknown>;
}

const server = `
import http from "node:http";
const pages = {
  "/": "<h1>Shop</h1><button id=ask onclick=\\"document.title = confirm('sure?') ? 'yes' : 'no'\\">Ask</button><iframe src='/inner'></iframe>",
  "/inner": "<button onclick=\\"parent.document.title = 'inner clicked'\\">Inner</button>",
  "/modal": "<main><button>Behind</button></main><div role=dialog aria-label='Cookie consent' style='position:fixed;inset:0;background:#0008'>Accept?</div>",
  "/plain": "<meta name=viewport content='width=device-width'><main><p>Nothing on top</p></main>",
  "/list": "<div id=list style='height:4000px'></div><script>let n=0;const more=()=>fetch('/api/items?from='+n).then(r=>r.json()).then(j=>{n+=j.items.length});more();addEventListener('scroll',()=>{if(scrollY+innerHeight>document.body.scrollHeight-2000)more()})</script>",
  "/later": "<p>wait</p><script>setTimeout(()=>{const d=document.createElement('div');d.id='ready';document.body.append(d)},700)</script>",
};
export const site = http.createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  if (url.pathname === "/api/items") {
    const from = Number(url.searchParams.get("from"));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ items: Array.from({ length: 10 }, (_, i) => ({ id: from + i })) }));
    return;
  }
  if (url.pathname === "/cookie") { response.end(String(request.headers.cookie ?? "")); return; }
  response.setHeader("content-type", "text/html");
  response.end(pages[url.pathname] ?? "missing");
});
await new Promise((done) => site.listen(0, "127.0.0.1", done));
export const base = "http://127.0.0.1:" + site.address().port;
`;

test("every file the skill names is there, and every reference is reachable from the skill", () => {
  for (const [name, text] of texts) {
    for (const [, path] of text.matchAll(/\]\((?:references\/)?([a-z0-9-]+\.md)\)/g)) expect([name, path, texts.has(path!)]).toEqual([name, path, true]);
    for (const [, path] of text.matchAll(/DIR\/(scripts\/[a-z]+\.mjs)/g)) expect([name, path, existsSync(join(skill, path!))]).toEqual([name, path, true]);
  }
  const fromSkill = texts.get("SKILL.md")!;
  for (const name of texts.keys()) if (name !== "SKILL.md") expect([name, fromSkill.includes(`references/${name}`)]).toEqual([name, true]);
});

test("the texts let the agent open a silent ego lite before the user is asked", () => {
  for (const name of ["SKILL.md", "setup.md"]) {
    const row = texts.get(name)!.split("\n").find((line) => line.startsWith("| `ego-broken` |"))!;
    expect([name, row.search(/open it yourself/i) >= 0, row.search(/open it yourself/i) < row.search(/user/)]).toEqual([name, true, true]);
  }
});

test("the user's browser is the one they named, else the default in use, else the only one in use, else a question", () => {
  const value = node(`
    import { decide } from ${JSON.stringify(doctor)};
    const c = (id, ...signals) => ({ id, label: id, signals });
    console.log(JSON.stringify({
      used: decide({ defaultBrowser: "chrome", candidates: [c("chrome", "default", "running"), c("brave", "used-this-week")] }),
      alone: decide({ defaultBrowser: "edge", candidates: [c("edge", "default"), c("chrome")] }),
      idle: decide({ defaultBrowser: "edge", candidates: [c("edge", "default"), c("arc", "running")] }),
      only: decide({ defaultBrowser: null, candidates: [c("vivaldi", "used-this-week"), c("chrome")] }),
      many: decide({ defaultBrowser: null, candidates: [c("vivaldi", "running"), c("chrome", "running")] }),
      foreign: decide({ defaultBrowser: "other:org.example.browser", candidates: [c("chrome", "running")] }),
      told: decide({ defaultBrowser: "chrome", candidates: [c("chrome", "default", "running")] }, "firefox"),
      unknown: decide({ defaultBrowser: null, candidates: [] }, "netscape"),
    }));`);
  expect(value).toMatchObject({
    used: { id: "chrome", confidence: "high" },
    alone: { id: "edge", confidence: "high" },
    idle: { id: null, needsChoice: true },
    only: { id: "vivaldi", confidence: "medium" },
    many: { id: null, needsChoice: true },
    foreign: { id: null, needsChoice: true },
    told: { id: "firefox", confidence: "told" },
    unknown: { id: null, needsChoice: true },
  });
  expect(String((value.idle as { reason: string }).reason)).toContain("arc");
});

test("the doctor tells ready, missing, broken and switched off apart", () => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const run = (env: Record<string, string>) => {
    const done = spawnSync(nodeBin, [doctor], { encoding: "utf8", env: { ...process.env, HOME: dir, NUMARU_HOME: join(dir, "nmr"), ...env } });
    return { code: done.status, value: JSON.parse(done.stdout) as { state: string; ego: { version: string | null }; remedy: string } };
  };
  expect(run({ PATH: `${bin}:/usr/bin:/bin` })).toMatchObject({ code: 2, value: { state: "no-ego" } });
  writeFileSync(join(bin, "ego-browser"), "#!/bin/sh\nexit 3\n");
  chmodSync(join(bin, "ego-browser"), 0o755);
  const broken = run({ PATH: `${bin}:/usr/bin:/bin` });
  expect(broken).toMatchObject({ code: 2, value: { state: "ego-broken" } });
  // Opening the app is the agent's step; the user is asked only after a second look.
  const steps = [/open (-g -a "ego lite"|ego lite yourself)/i, /run this doctor again/, /only if .*still ego-broken/i, /user/].map((step) => broken.value.remedy.search(step));
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
  expect(steps[0]).toBeGreaterThanOrEqual(0);
  writeFileSync(join(bin, "ego-browser"), "#!/bin/sh\necho 'ego-browser 9.1.2' >&2\n");
  expect(run({ PATH: `${bin}:/usr/bin:/bin` })).toMatchObject({ code: 0, value: { state: "ready", ego: { version: "9.1.2" } } });
  mkdirSync(join(dir, "nmr", "agent", "layer-data", "numaru"), { recursive: true });
  writeFileSync(join(dir, "nmr", "agent", "layer-data", "numaru", "settings.json"), JSON.stringify({ browser: { engine: "playwright" } }));
  const off = run({ PATH: `${bin}:/usr/bin:/bin` });
  expect(off).toMatchObject({ code: 2, value: { state: "attached-off" } });
  expect(off.value.remedy).toContain("browser.engine auto or ego");
});

test("a CloakBrowser profile keeps its first seed, and nothing may change its identity", () => {
  const value = node(`
    import { cloakPath, cloakProfile } from ${JSON.stringify(owned)};
    import { mkdirSync, writeFileSync, statSync } from "node:fs";
    const attempt = (work) => { try { return work(); } catch (error) { return { error: error.message }; } };
    const first = cloakProfile({ profileDir: "p", seed: 12345 });
    const again = cloakProfile({ profileDir: "p" });
    const root = "cloak";
    for (const name of ["chromium-140", "chromium-145"]) {
      const inside = process.platform === "darwin" ? [name, "Chromium.app", "Contents", "MacOS"] : [name];
      mkdirSync([root, ...inside].join("/"), { recursive: true });
      writeFileSync([root, ...inside, process.platform === "darwin" ? "Chromium" : "chrome"].join("/"), "");
    }
    console.log(JSON.stringify({
      first: first.seed, again: again.seed, args: first.args,
      folder: (statSync("p").mode & 0o777).toString(8), file: (statSync("p/.numaru-cloak.json").mode & 0o777).toString(8),
      other: attempt(() => cloakProfile({ profileDir: "p", seed: 54321 })),
      flag: attempt(() => cloakProfile({ profileDir: "p", args: ["--fingerprint=1"] })),
      low: attempt(() => cloakProfile({ profileDir: "q", seed: 999 })),
      random: cloakProfile({ profileDir: "r" }).seed,
      newest: cloakPath(root).includes("chromium-145"),
      none: attempt(() => cloakPath("nowhere")),
    }));`);
  expect(value).toMatchObject({ first: 12345, again: 12345, folder: "700", file: "600", newest: true });
  expect(value.args).toContain("--fingerprint=12345");
  expect((value.other as { error: string }).error).toContain("keeps seed 12345");
  expect((value.flag as { error: string }).error).toContain("--fingerprint=1");
  expect((value.low as { error: string }).error).toContain("10000 to 99999");
  expect(value.random as number).toBeGreaterThanOrEqual(10_000);
  expect((value.none as { error: string }).error).toContain("CLOAKBROWSER_BIN");
});

test("cookies are cleaned before they go in, and a HAR keeps what was seen", () => {
  const value = node(`
    import { sanitizeCookies, toHar } from ${JSON.stringify(owned)};
    const now = 1_000_000;
    console.log(JSON.stringify({
      cookies: sanitizeCookies([
        { name: "old", value: "1", domain: ".a.test", expires: now - 1 },
        { name: "__Host-id", value: "2", domain: ".a.test", path: "/x", secure: false },
        { name: "__Secure-t", value: "3", domain: "a.test" },
        { name: "s", value: "early", domain: "a.test", expires: now + 10, sameSite: "None" },
        { name: "s", value: "late", domain: "a.test", expires: now + 99 },
      ], now),
      har: toHar([{ url: "https://a.test/api?q=1", method: "POST", postData: "{}", requestHeaders: { "content-type": "application/json" }, status: 201, statusText: "Created", mimeType: "application/json", responseHeaders: {}, body: "[1]", size: 3, startedAt: 1000, finishedAt: 1250, failed: false }]).log,
    }));`);
  expect(value.cookies).toEqual([
    { name: "__Host-id", value: "2", path: "/", secure: true, httpOnly: false, url: "https://a.test/" },
    { name: "__Secure-t", value: "3", path: "/", secure: true, httpOnly: false, domain: "a.test" },
    { name: "s", value: "late", path: "/", secure: false, httpOnly: false, domain: "a.test", expires: 1_000_099 },
  ]);
  expect(value.har).toMatchObject({
    version: "1.2",
    entries: [{ time: 250, request: { method: "POST", queryString: [{ name: "q", value: "1" }], postData: { text: "{}" } }, response: { status: 201, content: { text: "[1]", size: 3 } } }],
  });
});

test("an owned browser reads frames by ref, answers dialogs, names overlays and leaves no profile behind", () => {
  const value = node(`
    ${server}
    import { launch, snapshot, byRef, layers, layersLine, snapshotWithLayers, emulate, viewport } from ${JSON.stringify(owned)};
    import { existsSync } from "node:fs";
    const owned = await launch();
    const out = { profile: owned.profile };
    try {
      const page = owned.page;
      await page.goto(base + "/");
      await page.frames()[1]?.waitForLoadState();
      const tree = await snapshot(page);
      out.inner = tree.match(/button "Inner" \\[ref=(f\\d+e\\d+)\\]/)?.[1];
      await byRef(page, out.inner).click();
      out.afterFrame = await page.title();
      await byRef(page, tree.match(/button "Ask" \\[ref=(e\\d+)\\]/)[1]).click();
      out.afterDialog = await page.title();
      await page.goto(base + "/modal");
      out.modal = layersLine(await layers(page));
      await page.goto(base + "/plain");
      out.plain = (await snapshotWithLayers(page)).split("\\n")[0];
      await emulate(page, "iphone-14");
      out.phone = { ...(await viewport(page)), agent: await page.evaluate(() => navigator.userAgent) };
      await emulate(page, null);
      out.back = await page.evaluate(() => navigator.userAgent.includes("iPhone"));
    } finally {
      out.log = typeof (await owned.close()) === "string";
      site.close();
    }
    out.removed = !existsSync(out.profile);
    console.log(JSON.stringify(out));`);
  expect(value).toMatchObject({ afterFrame: "inner clicked", afterDialog: "yes", plain: "@layers none", back: false, removed: true, log: true });
  expect(value.inner).toMatch(/^f\d+e\d+$/);
  expect(value.modal).toContain('@layers blocking=dialog "Cookie consent"');
  expect(value.phone).toMatchObject({ width: 390, scale: 3 });
  expect((value.phone as { agent: string }).agent).toContain("iPhone");
}, 60_000);

test("the network is read as data, collected while scrolling, stubbed, and traced to files", () => {
  const value = node(`
    ${server}
    import { launch, snoop, collectWhileScrolling, trace, routes, injectCookies } from ${JSON.stringify(owned)};
    import { readFileSync, readdirSync } from "node:fs";
    const owned = await launch();
    const out = {};
    try {
      const page = owned.page;
      const watcher = snoop(page);
      await page.goto(base + "/list");
      const first = await watcher.waitFor({ url: "/api/items", mimeType: "application/json" }, { timeoutMs: 10_000 });
      out.first = JSON.parse(first.body).items.length;
      const items = [];
      for await (const batch of collectWhileScrolling(page, watcher, { minItems: 30, maxScrolls: 8 })) items.push(...batch);
      out.collected = items.length >= 30;
      out.summary = watcher.summary().includes("GET 200 application/json");
      out.late = await watcher.waitFor({ url: "/never" }, { timeoutMs: 200 }).then(() => "found", (error) => error.message);
      watcher.dispose();
      const stub = routes(page);
      await stub.add("**/api/items*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: ["stub"] }) }));
      out.stubbed = await page.evaluate(() => fetch("/api/items?from=0").then((r) => r.json()));
      await stub.dispose();
      out.real = (await page.evaluate(() => fetch("/api/items?from=5").then((r) => r.json()))).items[0];
      const flight = trace(page, { dir: "flight" });
      await flight.step("open plain", () => page.goto(base + "/plain"));
      await flight.step("log", () => page.evaluate(() => console.log("hello trace")));
      out.trace = await flight.stop();
      const lines = readFileSync("flight/trace.jsonl", "utf8").trim().split("\\n").map((line) => JSON.parse(line));
      out.kinds = [...new Set(lines.map((line) => line.kind))].sort();
      out.shots = readdirSync("flight/screenshots").length;
      out.har = JSON.parse(readFileSync("flight/trace.har", "utf8")).log.entries.length > 0;
      out.cookies = await injectCookies(owned.context, [{ name: "who", value: "me", domain: "127.0.0.1", path: "/" }]);
      await page.goto(base + "/cookie");
      out.sent = await page.evaluate(() => document.body.innerText);
    } finally {
      await owned.close();
      site.close();
    }
    console.log(JSON.stringify(out));`);
  expect(value).toMatchObject({ first: 10, collected: true, summary: true, stubbed: { items: ["stub"] }, real: { id: 5 }, shots: 4, har: true, cookies: 1, sent: "who=me" });
  expect(value.late).toContain("within 200 ms");
  expect(value.trace).toMatchObject({ steps: 2, failed: 0 });
  expect(value.kinds).toEqual(expect.arrayContaining(["console", "navigation", "network", "step"]));
}, 60_000);

test("a person is waited for by condition or Done, never longer than the bound", () => {
  const value = node(`
    ${server}
    import { launch, requestHuman } from ${JSON.stringify(owned)};
    const owned = await launch();
    const out = {};
    try {
      const page = owned.page;
      await page.goto(base + "/later");
      out.until = await requestHuman(page, { prompt: "Sign in, please", until: { selector: "#ready" }, timeoutMs: 10_000, pollMs: 100 });
      out.banner = await page.evaluate(() => document.querySelectorAll("[data-numaru-human]").length);
      await page.goto(base + "/plain");
      out.timeout = await requestHuman(page, { prompt: "x", until: { selector: "#never" }, timeoutMs: 400, pollMs: 100 });
      const pressing = (async () => {
        await page.waitForFunction(() => document.querySelector("[data-numaru-human]"));
        await page.evaluate(() => document.querySelector("[data-numaru-human]").shadowRoot.querySelector("button").click());
      })();
      out.done = await requestHuman(page, { prompt: "Press Done", timeoutMs: 10_000, pollMs: 100 });
      await pressing;
      const stop = new AbortController();
      stop.abort();
      out.cancelled = await requestHuman(page, { signal: stop.signal });
    } finally {
      await owned.close();
      site.close();
    }
    console.log(JSON.stringify(out));`);
  expect(value).toMatchObject({ until: { outcome: "continued", reason: "until" }, banner: 0, timeout: { outcome: "timed_out" }, done: { outcome: "continued", reason: "done-button" }, cancelled: { outcome: "cancelled" } });
  expect((value.timeout as { elapsedMs: number }).elapsedMs).toBeLessThan(3000);
}, 60_000);

test("a profile the caller names is kept, a temporary one is not", () => {
  const value = node(`
    import { launch } from ${JSON.stringify(owned)};
    import { existsSync } from "node:fs";
    const kept = await launch({ profile: "mine" });
    await kept.page.goto("data:text/html,<p>x</p>");
    await kept.close();
    const passing = await launch();
    const path = passing.profile;
    await passing.close();
    let refused;
    try { await launch({ device: "nokia-3310" }); } catch (error) { refused = error.message; }
    console.log(JSON.stringify({ kept: existsSync("mine"), temporary: existsSync(path), refused }));`);
  expect(value).toMatchObject({ kept: true, temporary: false });
  expect(value.refused).toContain("iphone-14");
  expect(statSync(join(dir, "mine")).isDirectory()).toBe(true);
}, 60_000);

test("a CAPTCHA is attempted first, in both browsers; only two failed methods hand it over", () => {
  const skill = readFileSync(new URL("../../skills/browser/SKILL.md", import.meta.url), "utf8");
  expect(skill).toContain("A CAPTCHA is yours first, in the owned browser and in ego lite alike");
  expect(skill).toMatch(/Only two different failed methods pass it on/);
  expect(skill.split("## Only a person can pass")[1]).not.toMatch(/CAPTCHAs,/);
  const ladder = readFileSync(new URL("../../skills/browser/references/ladder.md", import.meta.url), "utf8");
  expect(ladder).toContain("A challenge is attempted there just as in an owned browser");
  const attached = readFileSync(new URL("../../skills/browser/references/attached.md", import.meta.url), "utf8");
  expect(attached).toContain("A CAPTCHA is not on that list: solve it yourself first");
});
