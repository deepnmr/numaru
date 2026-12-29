import { readFileSync, realpathSync, statSync } from "node:fs";
import { loadPart } from "../core/reinstall.ts";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { publicAddress } from "../core/address.ts";
import type { FeatureModule, ToolResult, ToolContext } from "../contract.ts";
import { textResult } from "../contract.ts";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import type { GuardService } from "../services.ts";
import type { Backend, BrowserSettings, Engine, PageInfo } from "./backend.ts";
import { egoCommand } from "./resolve.ts";

const string = (maxLength: number) => ({
  type: "string",
  minLength: 1,
  maxLength,
});
const irreversible =
  /pay|buy|purchase|order|checkout|send|submit|delete|remove|transfer|publish|post|subscribe|authorize|accept|deactivate|confirm payment|결제|구매|주문|보내기|전송|삭제|제출|송금|이체|탈퇴/i;
export const browser: FeatureModule = {
  name: "browser",
  settings: {
    defaults: { engine: "auto", executablePath: "", confirmPatterns: [] },
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        engine: { type: "string", enum: ["auto", "ego", "playwright"] },
        executablePath: { type: "string", maxLength: 4096 },
        confirmPatterns: { type: "array", maxItems: 100, items: string(200) },
      },
    },
  },
  setup(api, shared) {
    let backend: Backend | undefined;
    let renderer: Backend | undefined;
    let loading: Promise<Backend> | undefined;
    let startingRenderer: Promise<Backend> | undefined;
    let page: PageInfo | undefined;
    let counter = 0;
    let engine: Engine | undefined;
    // A stop by the person holds until they write again; the model cannot lift it.
    let stopped = false;
    const halt = () => {
      stopped = true;
    };
    const settings = () => shared.settings<BrowserSettings>("browser");
    const localFile = async (path: string, context: ToolContext) => {
      const file = realpathSync(resolve(context.cwd, path));
      const rel = relative(realpathSync(context.cwd), file);
      if (
        (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) &&
        (!context.ui.hasUI ||
          !(await context.ui.confirm(
            "Open file outside workspace?",
            JSON.stringify(file),
          )))
      )
        throw new Error("Outside workspace file access refused.");
      return file;
    };
    const pick = () =>
      settings().engine === "auto"
        ? egoCommand()
          ? "ego"
          : "playwright"
        : (settings().engine as Engine);
    const load = async () => {
      if (backend) return backend;
      if (loading) return loading;
      engine = pick();
      loading = (async () => {
        api.emit("browser_loaded", { engine });
        if (engine === "ego") {
          const command = egoCommand();
          if (!command)
            throw new Error(
              "ego browser is unavailable. Install ego lite or set browser.engine to playwright and run nmr browser install.",
            );
          const module = await loadPart("The ego browser backend", () => import("./ego.ts"));
          return module.createBackend(command);
        }
        if (renderer) return renderer;
        const module = await loadPart("The browser", () => import("./playwright.ts"));
        return module.createBackend(shared.configRoot(), settings());
      })();
      try {
        backend = await loading;
        return backend;
      } finally {
        loading = undefined;
      }
    };
    const redact = (text: string) =>
      shared.hasService("guard")
        ? shared.service<GuardService>("guard").redact(text).text
        : text;
    const result = (
      value: unknown,
      error = false,
      usedEngine = engine ?? pick(),
    ): ToolResult =>
      textResult(
        redact(
          JSON.stringify({
            engine: usedEngine,
            ...(typeof value === "object" && value !== null
              ? value
              : { message: value }),
          }),
        ),
        undefined,
        error,
      );
    const screenshot = (
      bytes: Buffer,
      context: ToolContext,
      usedEngine = engine ?? pick(),
    ): ToolResult => {
      const folder = ensurePrivateDir(
        join(
          ensurePrivateDir(join(realpathSync(context.cwd), ".numaru")),
          "screenshots",
        ),
      );
      const path = join(folder, `${Date.now()}-${++counter}.png`);
      writePrivateFile(path, bytes);
      return {
        ...result({ path }, false, usedEngine),
        content: [
          ...result({ path }, false, usedEngine).content,
          {
            type: "image",
            mimeType: "image/png",
            data: bytes.toString("base64"),
          },
        ],
      };
    };
    const close = async () => {
      if (loading) await loading;
      if (startingRenderer) renderer = await startingRenderer;
      if (backend) {
        await backend.close();
        if (renderer === backend) renderer = undefined;
        backend = undefined;
      }
      if (renderer) {
        await renderer.close();
        renderer = undefined;
      }
      page = undefined;
    };
    api.on("session_shutdown", async () => {
      await close();
    });
    api.on("input", (event) => {
      if (event.source !== "extension") stopped = false;
      return undefined;
    });
    api.registerCommand("browser-stop", {
      description: "Stop browser use until your next message.",
      async run(_, context) {
        halt();
        context.ui.notify("Browser stopped until your next message.");
      },
    });
    api.registerRpc("browser.stop", () => {
      halt();
      return { stopped };
    });
    const refusal = () =>
      result("Stopped by the user. Do not use the browser again before their next message.", true);
    api.registerTool({
      name: "browser",
      description:
        "Operate a browser in numaru's own workspace. Snapshot before element actions; refs expire after changes. Sensitive actions require confirmation.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["op"],
        properties: {
          op: {
            type: "string",
            enum: [
              "open",
              "snapshot",
              "click",
              "type",
              "press",
              "screenshot",
              "close",
              "status",
            ],
          },
          url: string(16384),
          ref: string(40),
          text: { type: "string", maxLength: 100000 },
          key: string(100),
          fullPage: { type: "boolean" },
        },
      },
      async execute(args, context) {
        if (args.op !== "status" && args.op !== "close" && stopped) return refusal();
        context.signal?.addEventListener("abort", halt, { once: true });
        if (context.signal?.aborted) halt();
        try {
          if (args.op === "status")
            return result({
              running: backend !== undefined,
              stopped,
              ...backend?.status(),
            });
          if (args.op === "close") {
            await close();
            return result({ closed: true });
          }
          const active = await load();
          if (stopped) return refusal();
          const approved = new Set<string>();
          active.setAccessPolicy?.(async (input) => {
            const url = new URL(input);
            if (url.protocol === "data:" || url.protocol === "about:")
              return true;
            if (url.protocol === "file:") {
              const path = fileURLToPath(url);
              if (approved.has(path)) return true;
              await localFile(path, context);
              approved.add(path);
              return true;
            }
            if (
              !["http:", "https:"].includes(url.protocol) ||
              url.username ||
              url.password
            )
              return false;
            const host = url.hostname.replace(/^\[|\]$/g, "");
            // Local development previews remain available under the browser tool permission.
            if (host === "localhost" || host === "127.0.0.1" || host === "::1")
              return true;
            const answers = isIP(host)
              ? [{ address: host }]
              : await lookup(host, { all: true });
            if (
              answers.length &&
              answers.every(({ address }) => publicAddress(address))
            )
              return true;
            if (approved.has(url.origin)) return true;
            if (
              !context.ui.hasUI ||
              !(await context.ui.confirm(
                "Open private network destination?",
                JSON.stringify(url.origin),
              ))
            )
              return false;
            approved.add(url.origin);
            return true;
          });
          switch (args.op) {
            case "open": {
              if (
                typeof args.url !== "string" ||
                !["http:", "https:", "file:", "data:"].includes(
                  new URL(args.url).protocol,
                )
              )
                return result(
                  "Provide an http, https, file or data URL.",
                  true,
                );
              const url = new URL(args.url);
              const destination =
                url.protocol === "file:"
                  ? pathToFileURL(await localFile(fileURLToPath(url), context))
                      .href
                  : url.href;
              page = undefined;
              await active.open(destination);
              return result({ opened: true });
            }
            case "snapshot":
              page = await active.snapshot();
              return result(page);
            case "screenshot":
              return screenshot(
                await active.screenshot(args.fullPage === true),
                context,
              );
            case "click":
            case "type":
            case "press": {
              const ref = typeof args.ref === "string" ? args.ref : "";
              const element = page?.elements.find((item) => item.ref === ref);
              if (!element)
                return result("Stale element ref. Take a new snapshot.", true);
              await active.validate(ref);
              const semantics = `${element.role} ${element.name} ${element.visibleText ?? ""} ${element.destination ?? ""}`;
              const patterns = settings().confirmPatterns.map(
                (source) => new RegExp(source, "i"),
              );
              const needsConfirm =
                (args.op === "click" &&
                  (element.inputType === "submit" ||
                    irreversible.test(semantics) ||
                    patterns.some((pattern) => pattern.test(semantics)))) ||
                (args.op === "press" &&
                  args.key !== "Tab" &&
                  args.key !== "Shift+Tab");
              if (
                needsConfirm &&
                (!context.ui.hasUI ||
                  !(await context.ui.confirm(
                    "Confirm browser action",
                    redact(
                      JSON.stringify({
                        title: page?.title,
                        url: page?.url,
                        element,
                      }),
                    ),
                  )))
              )
                return result("Action refused. Page unchanged.", true);
              await active.validate(ref);
              if (args.op === "click") await active.click(ref);
              else if (args.op === "type") {
                if (typeof args.text !== "string")
                  return result("Provide text.", true);
                await active.type(ref, args.text);
              } else {
                if (typeof args.key !== "string")
                  return result("Provide key.", true);
                await active.press(ref, args.key);
              }
              page = undefined;
              return result({ changed: true });
            }
            default:
              return result("Unknown browser operation.", true);
          }
        } catch (error) {
          if (stopped) return refusal();
          return result(
            error instanceof Error ? error.message : String(error),
            true,
          );
        } finally {
          context.signal?.removeEventListener("abort", halt);
        }
      },
    });
    api.registerTool({
      name: "html_render",
      description:
        "Render HTML text or a local HTML file to PNG with an isolated playwright renderer. Network requests are blocked; local assets stay inside the HTML folder.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          html: string(2000000),
          path: string(4096),
          width: { type: "integer", minimum: 1, maximum: 4096 },
          height: { type: "integer", minimum: 1, maximum: 4096 },
        },
      },
      async execute(args, context) {
        try {
          if (
            (typeof args.html === "string") ===
            (typeof args.path === "string")
          )
            return result("Provide exactly one of html or path.", true);
          const path =
            typeof args.path === "string"
              ? await localFile(args.path, context)
              : undefined;
          if (
            path &&
            (!statSync(path).isFile() || statSync(path).size > 2_000_000)
          )
            return result("HTML must be a file under 2 MB.", true);
          const html =
            typeof args.html === "string"
              ? args.html
              : readFileSync(path!, "utf8");
          const folder = path ? dirname(path) : context.cwd;
          const width = typeof args.width === "number" ? args.width : 1280;
          const height = typeof args.height === "number" ? args.height : 720;
          let active = backend?.engine === "playwright" ? backend : renderer;
          if (!active) {
            startingRenderer ??= (async () => {
              api.emit("browser_loaded", { engine: "playwright" });
              const module = await loadPart("The browser", () => import("./playwright.ts"));
              return module.createBackend(shared.configRoot(), settings());
            })().finally(() => (startingRenderer = undefined));
            active = renderer = await startingRenderer;
          }
          return screenshot(
            await active.render(html, folder, width, height),
            context,
            "playwright",
          );
        } catch (error) {
          return result(
            error instanceof Error ? error.message : String(error),
            true,
            "playwright",
          );
        }
      },
    });
  },
};
