import { spawn } from "node:child_process";
import {
  readdirSync,
  realpathSync,
  statSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureModule } from "../contract.ts";
import { textResult } from "../contract.ts";
import { trustedWorkspace } from "../shared.ts";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import { Connection, type Position, type Range } from "./connection.ts";
import { defaults, installs, launchFor, type Server } from "./servers.ts";
import { afterEdit } from "./after-edit.ts";
import { executable } from "../core/executable.ts";
import { childEnvironment } from "../core/child-environment.ts";

interface Settings {
  servers: Record<string, Server>;
  timeoutMs: number;
  diagnosticsWaitMs: number;
  maxChars: number;
  afterEdit: boolean;
}
interface Location {
  uri: string;
  range: Range;
}
interface Found {
  file: string;
  line: number;
  column: number;
  severity: string;
  message: string;
}
/** What the servers said about some files, and about which files they said nothing that counts. */
export interface Findings {
  diagnostics: Found[];
  /** Files with only an answer for an older text; it is among the diagnostics. */
  earlier: string[];
  silent: string[];
  failed: { file: string; error: Error }[];
}
interface Symbol {
  name: string;
  kind: number;
  range?: Range;
  location?: Location;
  children?: Symbol[];
}
interface Edit {
  range: Range;
  newText: string;
}
interface WorkspaceEdit {
  changes?: Record<string, Edit[]>;
  documentChanges?: { textDocument?: { uri: string }; edits?: Edit[] }[];
}
const string = { type: "string", minLength: 1, maxLength: 4096 };
const position = { type: "integer", minimum: 1, maximum: 10000000 };
const point = (p: Position) => ({ line: p.line + 1, column: p.character + 1 });
function safePath(root: string, value: string): string {
  const path = realpathSync(resolve(root, value));
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(root, rel) !== path)
    throw new Error("Path is outside the session workspace");
  return path;
}
/** Folders that hold what a build or an install made. */
const made = new Set(["node_modules", ".git", "dist", "build", "target", "vendor", ".venv", "venv", "__pycache__"]);
/** One file for every language of a folder, nearest first. A folder too large to walk gives those found so far. */
function samples(root: string, language: (path: string) => string | undefined): Map<string, string> {
  const found = new Map<string, string>();
  const pending = [root];
  let visited = 0;
  for (let folder = pending.shift(); folder !== undefined && visited < 10000; folder = pending.shift())
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      visited++;
      const path = join(folder, entry.name);
      if (entry.isDirectory() && !made.has(entry.name)) pending.push(path);
      const key = entry.isFile() ? language(path) : undefined;
      if (key !== undefined && !found.has(key)) found.set(key, path);
    }
  return found;
}
const severities = ["", "error", "warning", "information", "hint"];
const respawnLimit = 2;
const respawnRestMs = 60_000;
const atOnce = 4;
function files(path: string): string[] {
  const pending = [{ path, depth: 0 }];
  const result: string[] = [];
  let visited = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++visited > 10000 || item.depth > 64)
      throw new Error("Code inspection file limit exceeded");
    const info = statSync(item.path);
    if (info.isFile()) {
      result.push(item.path);
      continue;
    }
    if (!info.isDirectory()) continue;
    for (const entry of readdirSync(item.path, { withFileTypes: true })) {
      if (
        entry.isSymbolicLink() ||
        ["node_modules", ".git"].includes(entry.name)
      )
        continue;
      if (entry.isDirectory() || entry.isFile())
        pending.push({
          path: join(item.path, entry.name),
          depth: item.depth + 1,
        });
      if (pending.length + visited > 10000)
        throw new Error("Code inspection file limit exceeded");
    }
  }
  return result;
}

export const codetools: FeatureModule = {
  name: "codetools",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        servers: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: false,
            required: ["command", "args", "extensions"],
            properties: {
              command: string,
              args: { type: "array", maxItems: 100, items: string },
              extensions: {
                type: "array",
                minItems: 1,
                maxItems: 100,
                items: string,
              },
              initialization: {
                type: "object",
                description: "Options for the server's initialize request",
              },
            },
          },
        },
        timeoutMs: { type: "integer", minimum: 1, maximum: 120000 },
        diagnosticsWaitMs: { type: "integer", minimum: 1, maximum: 30000 },
        maxChars: { type: "integer", minimum: 100, maximum: 100000 },
        afterEdit: {
          type: "boolean",
          description:
            "Ask the language server after an edit in a trusted folder and add the errors to the result",
        },
      },
    },
    defaults: {
      servers: defaults,
      timeoutMs: 10000,
      diagnosticsWaitMs: 3000,
      maxChars: 4000,
      afterEdit: true,
    },
  },
  setup(api, shared) {
    const connections = new Map<string, Promise<Connection>>();
    const deaths = new Map<string, { count: number; at: number }>();
    const children = new Set<Connection>();
    const searches = new Set<ReturnType<typeof spawn>>();
    const approvedRoots = new Set<string>();
    const searchHome = mkdtempSync(join(tmpdir(), "numaru-code-search-"));
    ensurePrivateDir(searchHome);
    const searchConfig = join(searchHome, "sgconfig.yml");
    writePrivateFile(searchConfig, "ruleDirs: []\n");
    const settings = () => {
      const stored = shared.settings<Settings>("codetools");
      return { ...stored, servers: { ...defaults, ...stored.servers } };
    };
    const language = (path: string) =>
      Object.entries(settings().servers).find(([, server]) =>
        server.extensions.includes(extname(path)),
      )?.[0];
    const died = (key: string) => {
      const before = deaths.get(key);
      const at = Date.now();
      deaths.set(key, {
        count: before && at - before.at < respawnRestMs ? before.count + 1 : 1,
        at,
      });
    };
    async function connection(
      lang: string,
      file: string,
      root: string,
    ): Promise<Connection> {
      const server = settings().servers[lang];
      if (!server) throw new Error(`No language server configured for ${lang}`);
      const launch = launchFor(lang, server, file, root);
      const key = JSON.stringify([root, lang, launch.command, launch.args]);
      for (
        let previous = connections.get(key);
        previous;
        previous = connections.get(key)
      ) {
        const existing = await previous;
        if (!existing.client.dead) return existing;
        if (connections.get(key) !== previous) continue;
        connections.delete(key);
        died(key);
      }
      const past = deaths.get(key);
      const rest = past ? past.at + respawnRestMs - Date.now() : 0;
      if (past && past.count >= respawnLimit && rest > 0)
        throw new Error(
          `Language server exited after restart. It is started again on a call in ${Math.ceil(rest / 1000)} seconds or later.`,
        );
      const starting = (async () => {
        const state = new Connection(launch, root, settings().timeoutMs);
        const { client } = state;
        children.add(state);
        void client.closed.then(() => children.delete(state));
        api.emit("codetools_process", {
          pid: client.process.pid,
          language: lang,
          root,
        });
        try {
          await state.initialize(launch, root);
          return state;
        } catch (error) {
          client.kill();
          await client.closed;
          died(key);
          throw error;
        }
      })();
      connections.set(key, starting);
      try {
        return await starting;
      } catch (error) {
        connections.delete(key);
        throw error;
      }
    }
    async function open(
      path: string,
      root: string,
    ): Promise<{ state: Connection; uri: string }> {
      const lang = language(path);
      if (!lang)
        throw new Error(`No language server configured for ${extname(path)}`);
      const state = await connection(lang, path, root);
      return { state, uri: state.open(path, lang) };
    }
    async function diagnose(
      paths: string[],
      root: string,
      signal?: AbortSignal,
    ): Promise<Findings> {
      const answers: Findings[] = [];
      let next = 0;
      const worker = async () => {
        for (let at = next++; at < paths.length; at = next++) {
          signal?.throwIfAborted();
          const file = paths[at]!;
          const answer: Findings = {
            diagnostics: [],
            earlier: [],
            silent: [],
            failed: [],
          };
          answers[at] = answer;
          try {
            const { state, uri } = await open(file, root);
            const report = await state.diagnose(
              uri,
              settings().diagnosticsWaitMs,
              signal,
            );
            if (report.state !== "confirmed") answer[report.state].push(file);
            for (const item of report.items)
              answer.diagnostics.push({
                file,
                ...point(item.range.start),
                severity: severities[item.severity ?? 1] ?? "unknown",
                message: item.message,
              });
          } catch (error) {
            signal?.throwIfAborted();
            answer.failed.push({
              file,
              error: error instanceof Error ? error : new Error(String(error)),
            });
          }
        }
      };
      await Promise.all(Array.from({ length: atOnce }, worker));
      return {
        diagnostics: answers.flatMap((answer) => answer.diagnostics),
        earlier: answers.flatMap((answer) => answer.earlier),
        silent: answers.flatMap((answer) => answer.silent),
        failed: answers.flatMap((answer) => answer.failed),
      };
    }
    afterEdit(api, {
      settings,
      handles: (file) => language(file) !== undefined,
      trusted: (root) => approvedRoots.has(root) || trustedWorkspace(api, root),
      diagnose,
    });
    api.on("session_shutdown", async () => {
      for (const child of searches) child.kill("SIGKILL");
      await Promise.all([...children].map((state) => state.client.stop()));
      connections.clear();
      rmSync(searchHome, { recursive: true, force: true });
    });
    const schemas: Record<
      string,
      { properties: Record<string, unknown>; required: string[] }
    > = {
      code_diagnostics: { properties: { path: string }, required: ["path"] },
      code_definition: {
        properties: { path: string, line: position, column: position },
        required: ["path", "line", "column"],
      },
      code_references: {
        properties: { path: string, line: position, column: position },
        required: ["path", "line", "column"],
      },
      code_symbols: {
        properties: { path: string, query: string },
        required: [],
      },
      code_rename: {
        properties: {
          path: string,
          line: position,
          column: position,
          newName: { ...string, maxLength: 1024 },
        },
        required: ["path", "line", "column", "newName"],
      },
      code_search: {
        properties: { path: string, pattern: string, lang: string },
        required: ["path", "pattern", "lang"],
      },
      code_rewrite: {
        properties: {
          path: string,
          pattern: string,
          lang: string,
          rewrite: string,
        },
        required: ["path", "pattern", "lang", "rewrite"],
      },
    };
    for (const [name, schema] of Object.entries(schemas))
      api.registerTool({
        name,
        description:
          name === "code_rename" || name === "code_rewrite"
            ? "Preview code edits without writing files. Positions are 1-based."
            : "Inspect code in the session workspace. Positions are 1-based.",
        parameters: { type: "object", additionalProperties: false, ...schema },
        async execute(args, context) {
          try {
            const root = realpathSync(context.session.cwd());
            const path = safePath(root, String(args.path ?? "."));
            const trusted = approvedRoots.has(root) || trustedWorkspace(api, root);
            if (
              name !== "code_search" &&
              name !== "code_rewrite" &&
              !trusted
            ) {
              if (
                !context.ui.hasUI ||
                !(await context.ui.confirm(
                  "Trust code tools for this workspace?",
                  `Language servers may execute project code and local binaries in ${root}.`,
                ))
              )
                throw new Error(
                  "Code tools require workspace trust before starting a language server.",
                );
              approvedRoots.add(root);
            }
            const outputPath = (uri: string) =>
              safePath(root, fileURLToPath(uri));
            // A place outside the workspace is only named, never read: the standard library, a dependency, a jar.
            const place = (uri: string) => {
              if (!uri.startsWith("file:")) return { file: uri, outside: true };
              try {
                return { file: outputPath(uri) };
              } catch {
                return { file: fileURLToPath(uri), outside: true };
              }
            };
            const mark = (found: { outside?: boolean }) =>
              found.outside ? " (outside the workspace)" : "";
            const location = (loc: Location) => ({
              ...place(loc.uri),
              ...point(loc.range.start),
              endLine: loc.range.end.line + 1,
              endColumn: loc.range.end.character + 1,
            });
            let details: object;
            let text: string;
            if (name === "code_search" || name === "code_rewrite") {
              const command = executable(
                "ast-grep",
                root,
                trusted,
              );
              if (!command)
                throw new Error(
                  `Missing ast-grep. Install: ${installs["ast-grep"]}`,
                );
              const argv = [
                "run",
                "--config",
                searchConfig,
                "--pattern",
                String(args.pattern),
                "--lang",
                String(args.lang),
                "--json=stream",
              ];
              if (name === "code_rewrite")
                argv.push("--rewrite", String(args.rewrite));
              // Enumerating real files prevents ast-grep from traversing a link outside the workspace.
              const targets = files(path).map((file) => safePath(root, file));
              if (targets.length === 0)
                return textResult("No matches", { matches: [] });
              const stdout = await new Promise<string>(
                (resolveSearch, reject) => {
                  const child = spawn(command, [...argv, ...targets], {
                    cwd: searchHome,
                    env: childEnvironment(),
                    stdio: ["ignore", "pipe", "pipe"],
                  });
                  searches.add(child);
                  let out = "",
                    err = "";
                  const timer = setTimeout(() => {
                    child.kill("SIGKILL");
                    reject(new Error("ast-grep timed out"));
                  }, settings().timeoutMs);
                  child.stdout.setEncoding("utf8");
                  child.stderr.setEncoding("utf8");
                  child.stdout.on("data", (chunk: string) => {
                    if (
                      out.length + chunk.length >
                      4 * 1024 * 1024
                    ) {
                      child.kill("SIGKILL");
                      reject(new Error("ast-grep output exceeds limit"));
                      return;
                    }
                    out += chunk;
                  });
                  child.stderr.on("data", (chunk: string) => {
                    if (err.length + chunk.length > 65536) {
                      child.kill("SIGKILL");
                      reject(new Error("ast-grep error output exceeds limit"));
                      return;
                    }
                    err += chunk;
                  });
                  child.on("error", reject);
                  child.on("close", (code) => {
                    clearTimeout(timer);
                    searches.delete(child);
                    if (code === 0 || code === 1) resolveSearch(out);
                    else reject(new Error(`ast-grep failed: ${err}`));
                  });
                },
              );
              const matches = stdout
                .split("\n")
                .filter(Boolean)
                .slice(0, 1000)
                .map((line) => {
                  const match = JSON.parse(line) as {
                    file: string;
                    text: string;
                    replacement?: string;
                    range: { start: { line: number } };
                  };
                  return {
                    file: safePath(root, match.file),
                    line: match.range.start.line + 1,
                    oldText: match.text,
                    newText: match.replacement,
                  };
                });
              details = { matches };
              text = matches
                .map(
                  (match) =>
                    `${match.file}:${match.line}\n${match.oldText}${name === "code_rewrite" ? `\n=> ${match.newText}` : ""}`,
                )
                .join("\n");
            } else if (name === "code_diagnostics") {
              const diagnosticFiles = files(path).filter((file) =>
                language(file),
              );
              if (diagnosticFiles.length > 100)
                throw new Error(
                  "Diagnostics are limited to 100 files per call; choose a smaller path",
                );
              const found = await diagnose(
                diagnosticFiles,
                root,
                context.signal,
              );
              const [first] = found.failed;
              if (first && found.failed.length === diagnosticFiles.length)
                throw first.error;
              details = {
                ...found,
                failed: found.failed.map(({ file, error }) => ({
                  file,
                  message: error.message,
                })),
              };
              text = [
                ...found.failed.map(
                  ({ file, error }) => `${file}: not checked: ${error.message}`,
                ),
                ...found.silent.map(
                  (file) =>
                    `${file}: not confirmed: the server said nothing about this file within ${settings().diagnosticsWaitMs} ms, so it may still have problems.`,
                ),
                ...found.earlier.map(
                  (file) =>
                    `${file}: not confirmed: the server has not answered for the current text within ${settings().diagnosticsWaitMs} ms. What is listed for it comes from an earlier text.`,
                ),
                ...found.diagnostics.map(
                  (d) =>
                    `${d.file}:${d.line}:${d.column} ${d.severity} ${d.message}`,
                ),
              ].join("\n");
            } else if (name === "code_symbols") {
              if (!args.path && !args.query)
                throw new Error("Provide path or query");
              const symbols: {
                name: string;
                kind: number;
                file: string;
                line: number;
                column: number;
                outside?: boolean;
              }[] = [];
              const failures: Error[] = [];
              const add = (list: Symbol[], uri?: string, depth = 0) => {
                if (depth > 32) return;
                for (const symbol of list) {
                  if (symbols.length >= 1000) return;
                  const loc =
                    symbol.location ??
                    (uri && symbol.range
                      ? { uri, range: symbol.range }
                      : undefined);
                  if (loc)
                    symbols.push({
                      name: symbol.name,
                      kind: symbol.kind,
                      ...location(loc),
                    });
                  if (symbol.children) add(symbol.children, uri, depth + 1);
                }
              };
              if (args.path) {
                const { state, uri } = await open(path, root);
                add(
                  ((await state.client.request("textDocument/documentSymbol", {
                    textDocument: { uri },
                  })) ?? []) as Symbol[],
                  uri,
                );
              } else {
                const perLanguage = samples(root, language);
                for (const file of perLanguage.values()) {
                  try {
                    const { state } = await open(file, root);
                    add(
                      ((await state.client.request("workspace/symbol", {
                        query: args.query,
                      })) ?? []) as Symbol[],
                    );
                  } catch (error) {
                    failures.push(
                      error instanceof Error ? error : new Error(String(error)),
                    );
                  }
                }
                if (failures[0] && failures.length === perLanguage.size)
                  throw failures[0];
              }
              details = { symbols };
              text = [
                ...failures.map((error) => `Not searched: ${error.message}`),
                ...symbols.map(
                  (s) =>
                    `${s.name} kind=${s.kind} ${s.file}:${s.line}:${s.column}${mark(s)}`,
                ),
              ].join("\n");
            } else {
              if (
                !Number.isInteger(args.line) ||
                Number(args.line) < 1 ||
                !Number.isInteger(args.column) ||
                Number(args.column) < 1
              )
                throw new Error("line and column must be positive integers");
              const { state, uri } = await open(path, root);
              const params = {
                textDocument: { uri },
                position: {
                  line: Number(args.line) - 1,
                  character: Number(args.column) - 1,
                },
              };
              if (name === "code_rename") {
                if (!args.newName) throw new Error("newName is required");
                const prepared = await state.client.request(
                  "textDocument/prepareRename",
                  params,
                );
                if (prepared === null)
                  throw new Error("This symbol cannot be renamed");
                const edit = (await state.client.request(
                  "textDocument/rename",
                  { ...params, newName: args.newName },
                )) as WorkspaceEdit | null;
                const changes = [
                  ...Object.entries(edit?.changes ?? {}),
                  ...(edit?.documentChanges ?? [])
                    .filter((change) => change.textDocument)
                    .map(
                      (change) =>
                        [
                          change.textDocument?.uri ?? "",
                          change.edits ?? [],
                        ] as [string, Edit[]],
                    ),
                ];
                const edits = changes.slice(0, 1000).flatMap(([file, list]) =>
                  list.slice(0, 1000).map((e) => ({
                    file: outputPath(file),
                    range: {
                      start: point(e.range.start),
                      end: point(e.range.end),
                    },
                    newText: e.newText,
                  })),
                );
                details = { edits };
                text = edits
                  .map(
                    (e) =>
                      `${e.file}:${e.range.start.line}:${e.range.start.column}-${e.range.end.line}:${e.range.end.column} => ${e.newText}`,
                  )
                  .join("\n");
              } else {
                const result = await state.client.request(
                  name === "code_definition"
                    ? "textDocument/definition"
                    : "textDocument/references",
                  { ...params, context: { includeDeclaration: false } },
                );
                const list = (
                  result === null
                    ? []
                    : Array.isArray(result)
                      ? result
                      : [result]
                ) as (
                  Location | { targetUri: string; targetSelectionRange: Range }
                )[];
                const locations = list
                  .slice(0, 1000)
                  .map((loc) =>
                    location(
                      "targetUri" in loc
                        ? {
                            uri: loc.targetUri,
                            range: loc.targetSelectionRange,
                          }
                        : loc,
                    ),
                  );
                details = { locations };
                text = locations
                  .map((loc) => `${loc.file}:${loc.line}:${loc.column}${mark(loc)}`)
                  .join("\n");
              }
            }
            text ||= "No results";
            const limit = settings().maxChars;
            if (text.length > limit) {
              const note = `\n[truncated ${text.length - limit + 50} characters]`;
              const keep = limit - note.length;
              text = `${text.slice(0, keep)}\n[truncated ${text.length - keep} characters]`;
            }
            return textResult(text, details);
          } catch (error) {
            return textResult(
              (error instanceof Error ? error.message : String(error)).slice(
                0,
                settings().maxChars,
              ),
              undefined,
              true,
            );
          }
        },
      });
  },
};
