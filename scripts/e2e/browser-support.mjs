import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { check } from "./lib.mjs";

export function configure(world) {
  const folder = process.env.NUMARU_BROWSER_DIR;
  check(folder, "Set NUMARU_BROWSER_DIR to the downloaded Chromium directory.");
  const find = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) {
        const found = find(path);
        if (found) return found;
      } else if (
        ["chrome-headless-shell", "headless_shell"].includes(item.name)
      )
        return path;
    }
  };
  const executablePath = find(folder);
  check(
    executablePath,
    "Chromium headless shell missing in NUMARU_BROWSER_DIR.",
  );
  world.settings({ browser: { engine: "playwright", executablePath } });
}
export const html = `<title>Browser local test</title><form onsubmit="event.preventDefault();document.querySelector('output').textContent='entered'">
<label>Name<input aria-label="Name" oninput="document.querySelector('output').textContent='typed:'+this.value"></label>
<input type="password" value="PRIVATE_PASSWORD_MARKER">
<button type="button" onclick="document.querySelector('output').textContent='clicked'">Change</button>
<button type="button" onclick="document.querySelector('output').textContent='deleted'">Delete</button></form><output>initial</output>`;
export async function server() {
  const app = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(html);
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${app.address().port}/`,
    close: () =>
      new Promise((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
export async function steps(world, operations, prompt = "browser work") {
  const rules = operations.map((operation, index) => ({
    ...(index === 0 ? { match: prompt } : { onTool: ".*" }),
    times: 1,
    toolCalls: [
      { name: operation.name ?? "browser", arguments: operation.args },
    ],
  }));
  rules.push({ onTool: ".*", text: "$RESULT" });
  world.script(rules);
  const run = await world.ask(prompt);
  check(run.code === 0, `engine exited ${run.code}: ${run.stderr}`);
  return run;
}
export function results(run) {
  return run.events
    .filter((event) => event.type === "tool_execution_end")
    .map((event) => event.result);
}
export function text(result) {
  return (
    result?.content
      ?.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("") ?? ""
  );
}
export function parsed(result) {
  return JSON.parse(text(result));
}
export const op = (operation, extra = {}) => ({
  args: { op: operation, ...extra },
});
