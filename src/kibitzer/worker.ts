// The resident's side. It has five tools and none of them does anything here: each call is handed to the main
// process, which checks and answers it. The process holds no tool that can write, run or send anything.
import type { Api } from "../contract.ts";
import { textResult } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";

/** The engine cuts a dialog title at 2000 characters; a cut request would not parse. */
const requestChars = 1900;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const line = { type: "integer", minimum: 1, maximum: 1_000_000 };

export const workerTools = [
  {
    name: "read",
    description: "Read part of a text file in the project folder. Read-only.",
    properties: { path: text(1000), offset: line, limit: line },
    required: ["path"],
  },
  {
    // Not named "grep": the engine refuses a tool under the name of its own search as soon as any rule could mean a file
    // below the folder, because it cannot filter the results. The search leaves such files out itself (workspace.ts).
    name: "project_search",
    description: "Search the project files by JavaScript regular expression, line by line. Files git ignores and files the permission rules close are left out. Read-only.",
    properties: { pattern: text(400), path: text(1000), ignoreCase: { type: "boolean" } },
    required: ["pattern"],
  },
  {
    name: "session_entries",
    description: "Read messages of the observed session that come after a position (the `at` of an event).",
    properties: { since: { type: "integer", minimum: 0, maximum: 10_000_000 } },
    required: ["since"],
  },
  {
    name: "memory",
    description:
      "Search the stored notes or read one of them. There is no way to change notes. When the envelope allows related terms, a search may add synonyms, keywords (the topic in the other languages of the user), related (looser words) and noteLine (a sentence such a note might hold); they count less than the query.",
    properties: {
      op: { type: "string", enum: ["search", "read"] },
      query: text(400),
      name: text(64),
      synonyms: { type: "array", maxItems: 8, items: text(60) },
      keywords: { type: "array", maxItems: 8, items: text(60) },
      related: { type: "array", maxItems: 8, items: text(60) },
      noteLine: text(200),
    },
    required: ["op"],
  },
  {
    name: "nudge",
    description:
      "Pass one stored note on to the observed agent. `hint` is one sentence of at most 200 characters that states what the note records.",
    properties: { name: text(64), hint: text(400) },
    required: ["name", "hint"],
  },
] as const;

/** Offered and answered only while the session itself can read files. */
export const fileTools: ReadonlySet<string> = new Set(["read", "project_search"]);

/** The tools a resident gets. Without `files` it has none that opens a file of the project. */
export const toolNames = (files: boolean): string[] =>
  workerTools.map(({ name }) => name).filter((name) => files || !fileTools.has(name));

export function setupWorker(api: Api): void {
  for (const { name, description, properties, required } of workerTools)
    api.registerTool(
      {
        name,
        description,
        parameters: { type: "object", additionalProperties: false, properties, required },
        async execute(args, context) {
          const request = JSON.stringify({ tool: name, args });
          if (request.length > requestChars)
            return textResult("The arguments are too long.", undefined, true);
          const reply = await context.ui.input(request);
          const answer: unknown = reply === undefined ? undefined : JSON.parse(reply);
          if (!isRecord(answer) || typeof answer.text !== "string")
            return textResult("No answer.", undefined, true);
          return textResult(answer.text, undefined, answer.failed === true);
        },
      },
      { override: true },
    );
}
