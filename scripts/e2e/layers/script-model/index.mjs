// Test-only layer: a scripted model whose replies come from the JSON file named by NUMARU_E2E_SCRIPT.
// Rules are tried in order; the first one whose conditions all hold answers.
//   { model?, match?, onTool?, text?, toolCalls?, error?, times? }
//   match: regular expression on the last user text. onTool: regular expression on the tool name of the first result.
//   text may hold $RESULT (the tool result texts) and $1..$9 (groups of match).
// Every request and every system prompt is appended to NUMARU_E2E_LOG as one JSON line.
import { appendFileSync, readFileSync } from "node:fs";

const scriptPath = process.env.NUMARU_E2E_SCRIPT ?? "";
const logPath = process.env.NUMARU_E2E_LOG ?? "";
const used = new Map();
const log = (record) => {
  if (logPath !== "") appendFileSync(logPath, `${JSON.stringify(record)}\n`);
};
const fill = (value, groups, result) =>
  typeof value === "string"
    ? value
        .replaceAll("$RESULT", () => result)
        .replace(/\$([1-9])/g, (_all, digit) => groups?.[Number(digit)] ?? "")
    : value;
const fillDeep = (value, groups, result) => {
  if (Array.isArray(value))
    return value.map((entry) => fillDeep(entry, groups, result));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        fillDeep(entry, groups, result),
      ]),
    );
  return fill(value, groups, result);
};

function respond(request) {
  log({ kind: "request", ...request });
  const rules =
    scriptPath === "" ? [] : JSON.parse(readFileSync(scriptPath, "utf8")).rules;
  const result = request.toolResults.map((entry) => entry.text).join("\n");
  const first = request.toolResults[0];
  for (const [index, rule] of rules.entries()) {
    if (rule.model !== undefined && rule.model !== request.model) continue;
    if ((rule.onTool !== undefined) !== (first !== undefined)) continue;
    if (
      rule.onTool !== undefined &&
      !new RegExp(rule.onTool).test(first.toolName)
    )
      continue;
    const groups =
      rule.match === undefined
        ? null
        : new RegExp(rule.match, "s").exec(request.lastText);
    if (rule.match !== undefined && groups === null) continue;
    const count = used.get(index) ?? 0;
    if (rule.times !== undefined && count >= rule.times) continue;
    used.set(index, count + 1);
    if (rule.error !== undefined)
      return {
        kind: "error",
        message: rule.error.message,
        status: rule.error.status,
      };
    const reply = { kind: "message" };
    if (rule.text !== undefined) reply.text = fill(rule.text, groups, result);
    if (rule.toolCalls !== undefined)
      reply.toolCalls = fillDeep(rule.toolCalls, groups, result);
    return reply;
  }
  if (first !== undefined)
    return {
      kind: "message",
      text: `${request.model} saw ${first.toolName}: ${result}`,
    };
  return {
    kind: "message",
    text: `${request.model} echo: ${request.lastText}`,
  };
}

export default function setup(api) {
  api.registerProvider("script", {
    kind: "scripted",
    models: [{ id: "main" }, { id: "second" }, { id: "third", reasoning: true }],
    respond,
  });
  api.on("before_agent_start", (event) => {
    log({ kind: "system", systemPrompt: event.systemPrompt });
  });
  for (const name of ["context_with_system", "before_provider_request"]) {
    api.on(name, (event) => {
      log({ kind: name, event });
    });
  }
}
