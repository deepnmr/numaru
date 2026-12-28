import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Backend, PageInfo } from "./backend.ts";
import { elementSelector, inspectPage } from "./dom.ts";

export function runEgo(command: string, script: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      ["nodejs", "-e", script],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error("ego browser command failed."));
          return;
        }
        const line = `${stdout}\n${stderr}`
          .split("\n")
          .find((item) => item.startsWith("NUMARU_RESULT:"));
        if (!line) {
          reject(new Error("ego browser returned no result."));
          return;
        }
        try {
          resolve(JSON.parse(line.slice("NUMARU_RESULT:".length)) as unknown);
        } catch {
          reject(new Error("ego browser returned invalid JSON."));
        }
      },
    );
  });
}

export async function createBackend(command: string): Promise<Backend> {
  const name = `numaru-${randomUUID()}`;
  const prefix = `const task = await useTaskSpace(${JSON.stringify(name)}); const page = task.page("p1");`;
  const send = (script: string) => runEgo(command, `${prefix}\n${script}`);
  await runEgo(
    command,
    `await createTaskSpace(${JSON.stringify(name)}); console.log("NUMARU_RESULT:null");`,
  );
  let serial = 0;
  let allowed: ((url: string) => Promise<boolean>) | undefined;
  const refs = new Map<string, number>();
  const inspected = new Map<string, string>();
  const target = (ref: string) => {
    const index = refs.get(ref);
    if (index === undefined)
      throw new Error("Stale element ref. Take a new snapshot.");
    return `${elementSelector} >> nth=${index}`;
  };
  return {
    engine: "ego",
    setAccessPolicy(policy) {
      allowed = policy;
    },
    async open(url) {
      if (allowed && !(await allowed(url)))
        throw new Error("Browser destination refused.");
      refs.clear();
      await send(
        `await page.goto(${JSON.stringify(url)}); console.log("NUMARU_RESULT:null");`,
      );
    },
    async snapshot() {
      refs.clear();
      // Fixed extraction returns no password values, cookies, storage, or caller code.
      const data = (await send(
        `const result = await page.evaluate(${inspectPage.toString()}); console.log("NUMARU_RESULT:" + JSON.stringify(result));`,
      )) as Omit<PageInfo, "elements"> & {
        elements: (Omit<PageInfo["elements"][number], "ref"> & {
          index: number;
        })[];
      };
      return {
        ...data,
        elements: data.elements.map(({ index, ...item }) => {
          const ref = `e${++serial}`;
          refs.set(ref, index);
          inspected.set(ref, JSON.stringify(item));
          return { ref, ...item };
        }),
      };
    },
    async validate(ref) {
      const index = refs.get(ref);
      if (index === undefined)
        throw new Error("Stale element ref. Take a new snapshot.");
      const data = (await send(
        `const result = await page.evaluate(${inspectPage.toString()}); console.log("NUMARU_RESULT:" + JSON.stringify(result));`,
      )) as { elements: (Record<string, unknown> & { index: number })[] };
      const found = data.elements[index];
      if (!found) throw new Error("Element changed. Take a new snapshot.");
      const { index: _index, ...item } = found;
      if (JSON.stringify(item) !== inspected.get(ref))
        throw new Error("Element changed. Take a new snapshot.");
    },
    async click(ref) {
      const selector = target(ref);
      refs.clear();
      await send(
        `await page.click(${JSON.stringify(selector)}); console.log("NUMARU_RESULT:null");`,
      );
    },
    async type(ref, text) {
      const selector = target(ref);
      refs.clear();
      await send(
        `await page.fill(${JSON.stringify(selector)}, ${JSON.stringify(text)}); console.log("NUMARU_RESULT:null");`,
      );
    },
    async press(ref, key) {
      const selector = target(ref);
      refs.clear();
      await send(
        `await page.press(${JSON.stringify(selector)}, ${JSON.stringify(key)}); console.log("NUMARU_RESULT:null");`,
      );
    },
    async screenshot(fullPage) {
      const folder = mkdtempSync(join(tmpdir(), "numaru-ego-"));
      const path = join(folder, "screen.png");
      try {
        await send(
          `await page.screenshot({ path: ${JSON.stringify(path)}, fullPage: ${fullPage} }); console.log("NUMARU_RESULT:null");`,
        );
        return readFileSync(path);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
    async render() {
      throw new Error("HTML rendering needs browser.engine set to playwright.");
    },
    async close() {
      refs.clear();
      await send(
        'await task.finish({ keep: [] }); console.log("NUMARU_RESULT:null");',
      );
    },
    status: () => ({}),
  };
}
