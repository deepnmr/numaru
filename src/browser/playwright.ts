import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve, relative, isAbsolute, join } from "node:path";
import { realpathSync, rmSync } from "node:fs";
import type { BrowserContext, ElementHandle, Page } from "playwright-core";
import { ensurePrivateDir } from "../core/private-files.ts";
import type { Backend, BrowserSettings, PageInfo } from "./backend.ts";
import { elementSelector, inspectPage } from "./dom.ts";
import { executable, libraryPath } from "./resolve.ts";

export async function createBackend(
  root: string,
  settings: BrowserSettings,
): Promise<Backend> {
  const library = (await import(
    pathToFileURL(libraryPath(root)).href
  )) as typeof import("playwright-core");
  const profile = ensurePrivateDir(join(root, "browser", "profile"));
  const executablePath = executable(root, settings.executablePath);
  const context = await library.chromium.launchPersistentContext(profile, {
    executablePath,
    headless: true,
    serviceWorkers: "block",
    env: {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: join(root, "browser", "browsers"),
    },
  });
  // Persistent contexts do not expose BrowserServer; the process is identified by its private profile argument.
  const rows = spawnSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
  }).stdout.split("\n");
  const pid =
    Number(
      rows
        .find((row) => row.includes(`--user-data-dir=${profile}`))
        ?.trim()
        .split(/\s+/)[0],
    ) || undefined;
  const page: Page = context.pages()[0] ?? (await context.newPage());
  let accessPolicy: ((url: string) => Promise<boolean>) | undefined;
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    const protocol = new URL(url).protocol;
    const allowed = accessPolicy
      ? await accessPolicy(url).catch(() => false)
      : ["http:", "https:", "data:"].includes(protocol);
    if (allowed) await route.continue();
    else await route.abort("blockedbyclient");
  });
  let serial = 0;
  const refs = new Map<string, ElementHandle>();
  const inspected = new Map<string, string>();
  const target = (ref: string) => {
    const node = refs.get(ref);
    if (!node) throw new Error("Stale element ref. Take a new snapshot.");
    return node;
  };
  const clear = () => {
    for (const handle of refs.values()) void handle.dispose();
    refs.clear();
    inspected.clear();
  };
  page.on("framenavigated", clear);
  const shoot = async (p: Page, fullPage: boolean) => {
    const passwords = p.locator('input[type="password"]');
    return p.screenshot({ type: "png", fullPage, mask: [passwords] });
  };
  return {
    engine: "playwright",
    setAccessPolicy(policy) {
      accessPolicy = policy;
    },
    async open(url) {
      if (
        accessPolicy
          ? !(await accessPolicy(url))
          : !["http:", "https:", "data:"].includes(new URL(url).protocol)
      )
        throw new Error("Browser destination refused.");
      clear();
      await page.goto(url, { waitUntil: "load", timeout: 20_000 });
    },
    async snapshot(): Promise<PageInfo> {
      clear();
      const data = await page.evaluate(inspectPage);
      const nodes = await page.$$(elementSelector);
      return {
        ...data,
        elements: data.elements.map(({ index, ...item }) => {
          const ref = `e${++serial}`;
          const node = nodes[index];
          if (node) refs.set(ref, node);
          inspected.set(ref, JSON.stringify(item));
          return { ref, ...item };
        }),
      };
    },
    async validate(ref) {
      const node = target(ref);
      const index = await node.evaluate(
        (element, selector) =>
          [...document.querySelectorAll(selector)].findIndex(
            (node) => node === element,
          ),
        elementSelector,
      );
      const current = await page.evaluate(inspectPage);
      const found = current.elements[index];
      if (!found) throw new Error("Stale element ref. Take a new snapshot.");
      const { index: _index, ...item } = found;
      if (JSON.stringify(item) !== inspected.get(ref))
        throw new Error("Element changed. Take a new snapshot.");
    },
    async click(ref) {
      const node = target(ref);
      try {
        await node.click({ timeout: 10_000 });
      } finally {
        clear();
      }
    },
    async type(ref, text) {
      const node = target(ref);
      try {
        await node.fill(text, { timeout: 10_000 });
      } finally {
        clear();
      }
    },
    async press(ref, key) {
      const node = target(ref);
      try {
        await node.press(key, { timeout: 10_000 });
      } finally {
        clear();
      }
    },
    screenshot: (fullPage) => shoot(page, fullPage),
    async render(html, folder, width, height) {
      const renderProfile = ensurePrivateDir(
        join(root, "browser", `render-${Date.now()}-${++serial}`),
      );
      const isolated: BrowserContext =
        await library.chromium.launchPersistentContext(renderProfile, {
          executablePath,
          headless: true,
          serviceWorkers: "block",
          proxy: { server: "http://127.0.0.1:9", bypass: "" },
          args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
          viewport: { width, height },
        });
      try {
        await isolated.routeWebSocket("**/*", (socket) => socket.close());
        await isolated.addInitScript(() => {
          // Rendering has no peer-to-peer networking requirement.
          Object.defineProperty(globalThis, "RTCPeerConnection", {
            value: undefined,
          });
          Object.defineProperty(globalThis, "webkitRTCPeerConnection", {
            value: undefined,
          });
        });
        await isolated.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          let allowed = url.protocol === "data:";
          if (url.protocol === "file:") {
            try {
              const child = relative(
                realpathSync(folder),
                realpathSync(decodeURIComponent(url.pathname)),
              );
              allowed = !child.startsWith("..") && !isAbsolute(child);
            } catch {
              allowed = false;
            }
          }
          if (allowed) await route.continue();
          else await route.abort("blockedbyclient");
        });
        const rendered = isolated.pages()[0] ?? (await isolated.newPage());
        await rendered
          .goto(pathToFileURL(resolve(folder) + "/").href)
          .catch(() => undefined);
        await rendered.setContent(html, { waitUntil: "load", timeout: 10_000 });
        return await shoot(rendered, true);
      } finally {
        await isolated.close();
        rmSync(renderProfile, { recursive: true, force: true });
      }
    },
    async close() {
      clear();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          context.close(),
          new Promise<void>((done) => {
            timer = setTimeout(() => {
              if (pid) {
                const kill = (parent: number) => {
                  const result = spawnSync("pgrep", ["-P", String(parent)], {
                    encoding: "utf8",
                  });
                  for (const child of result.stdout
                    .trim()
                    .split(/\s+/)
                    .filter(Boolean))
                    kill(Number(child));
                  try {
                    process.kill(parent, "SIGKILL");
                  } catch {
                    /* already gone */
                  }
                };
                kill(pid);
              }
              done();
            }, 3000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    status: () => ({ ...(pid ? { pid } : {}), profile }),
  };
}
