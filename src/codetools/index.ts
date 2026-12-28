import { spawn } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FeatureModule } from "../contract.ts";
import { textResult } from "../contract.ts";
import { trustedWorkspace } from "../shared.ts";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import { Client, type Server } from "./client.ts";
import { executable } from "../core/executable.ts";
import { childEnvironment } from "../core/child-environment.ts";

interface Settings {
  servers: Record<string, Server>;
  timeoutMs: number;
  diagnosticsWaitMs: number;
  maxChars: number;
}
interface Position {
  line: number;
  character: number;
}
interface Range {
  start: Position;
  end: Position;
}
interface Location {
  uri: string;
  range: Range;
}
interface Diagnostic {
  range: Range;
  severity?: number;
  message: string;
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
interface Connection {
  client: Client;
  opened: Map<string, { text: string; version: number }>;
  diagnostics: Map<string, Diagnostic[]>;
  waiters: Map<string, Set<() => void>>;
}
const defaults: Record<string, Server> = {
  typescript: {
    command: "typescript-language-server",
    args: ["--stdio"],
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"],
  },
  python: {
    command: "pyright-langserver",
    args: ["--stdio"],
    extensions: [".py"],
  },
  go: { command: "gopls", args: [], extensions: [".go"] },
  rust: { command: "rust-analyzer", args: [], extensions: [".rs"] },
};
const installs: Record<string, string> = {
  "typescript-language-server":
    "npm install -D typescript typescript-language-server",
  "pyright-langserver": "npm install -D pyright",
  gopls: "go install golang.org/x/tools/gopls@latest",
  "rust-analyzer": "rustup component add rust-analyzer",
  "ast-grep": "npm install -D @ast-grep/cli",
};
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
            },
          },
        },
        timeoutMs: { type: "integer", minimum: 1, maximum: 120000 },
        diagnosticsWaitMs: { type: "integer", minimum: 1, maximum: 30000 },
        maxChars: { type: "integer", minimum: 100, maximum: 100000 },
      },
    },
    defaults: {
      servers: defaults,
      timeoutMs: 10000,
      diagnosticsWaitMs: 2000,
      maxChars: 4000,
    },
  },
  setup(api, shared) {
    const connections = new Map<string, Promise<Connection>>();
    const restarts = new Set<string>();
    const children = new Set<Client>();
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
    async function connection(lang: string, root: string): Promise<Connection> {
      const key = `${root}\0${lang}`;
      const previous = connections.get(key);
      if (previous) {
        const existing = await previous;
        if (!existing.client.dead) return existing;
        if (restarts.has(key))
          throw new Error("Language server exited after restart");
        restarts.add(key);
        connections.delete(key);
      }
      const starting = (async () => {
        const server = settings().servers[lang];
        if (!server)
          throw new Error(`No language server configured for ${lang}`);
        const command = executable(server.command, root, true);
        if (!command)
          throw new Error(
            `Missing language server ${server.command}. Install: ${installs[server.command] ?? `install ${server.command} and add it to PATH`}`,
          );
        const client = new Client(
          command,
          server.args,
          root,
          settings().timeoutMs,
        );
        children.add(client);
        api.emit("codetools_process", {
          pid: client.process.pid,
          language: lang,
          root,
        });
        const state: Connection = {
          client,
          opened: new Map(),
          diagnostics: new Map(),
          waiters: new Map(),
        };
        client.onNotification = (method, params) => {
          if (method !== "textDocument/publishDiagnostics") return;
          const value = params as { uri: string; diagnostics: Diagnostic[] };
          state.diagnostics.set(value.uri, value.diagnostics);
          for (const done of state.waiters.get(value.uri) ?? []) done();
        };
        try {
          await client.request("initialize", {
            processId: process.pid,
            rootUri: pathToFileURL(root).href,
            capabilities: {
              textDocument: {
                publishDiagnostics: {},
                synchronization: {},
                definition: { linkSupport: true },
                rename: { prepareSupport: true },
              },
              workspace: { configuration: true, workspaceFolders: true },
            },
            workspaceFolders: [
              { uri: pathToFileURL(root).href, name: "workspace" },
            ],
          });
          client.notify("initialized", {});
          return state;
        } catch (error) {
          client.kill();
          await client.closed;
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
      const state = await connection(lang, root);
      const uri = pathToFileURL(path).href;
      const info = statSync(path);
      if (!info.isFile() || info.size > 2 * 1024 * 1024)
        throw new Error("Code tools require regular files under 2 MiB");
      const text = readFileSync(path, "utf8");
      const prior = state.opened.get(uri);
      if (!prior || prior.text !== text) {
        state.diagnostics.delete(uri);
        const version = (prior?.version ?? 0) + 1;
        if (prior)
          state.client.notify("textDocument/didChange", {
            textDocument: { uri, version },
            contentChanges: [{ text }],
          });
        else
          state.client.notify("textDocument/didOpen", {
            textDocument: {
              uri,
              languageId:
                lang === "typescript" && /\.jsx?$/.test(path)
                  ? "javascript"
                  : lang,
              version,
              text,
            },
          });
        state.opened.set(uri, { text, version });
        if (state.opened.size > 100) {
          const oldest = state.opened.keys().next().value;
          if (oldest !== undefined) {
            state.client.notify("textDocument/didClose", {
              textDocument: { uri: oldest },
            });
            state.opened.delete(oldest);
            state.diagnostics.delete(oldest);
          }
        }
      }
      return { state, uri };
    }
    api.on("session_shutdown", async () => {
      for (const child of searches) child.kill("SIGKILL");
      await Promise.all([...children].map((client) => client.stop()));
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
            const location = (loc: Location) => ({
              file: outputPath(loc.uri),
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
                  child.stdout.on("data", (chunk: Buffer) => {
                    if (
                      Buffer.byteLength(out) + chunk.length >
                      4 * 1024 * 1024
                    ) {
                      child.kill("SIGKILL");
                      reject(new Error("ast-grep output exceeds limit"));
                      return;
                    }
                    out += chunk.toString();
                  });
                  child.stderr.on("data", (chunk: Buffer) => {
                    if (Buffer.byteLength(err) + chunk.length > 65536) {
                      child.kill("SIGKILL");
                      reject(new Error("ast-grep error output exceeds limit"));
                      return;
                    }
                    err += chunk.toString();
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
              const diagnostics: {
                file: string;
                line: number;
                column: number;
                severity: string;
                message: string;
              }[] = [];
              const diagnosticFiles = files(path).filter((file) =>
                language(file),
              );
              if (diagnosticFiles.length > 100)
                throw new Error(
                  "Diagnostics are limited to 100 files per call; choose a smaller path",
                );
              for (const file of diagnosticFiles) {
                context.signal?.throwIfAborted();
                const { state, uri } = await open(file, root);
                if (!state.diagnostics.has(uri))
                  await new Promise<void>((done) => {
                    const listeners = state.waiters.get(uri) ?? new Set();
                    const finish = () => {
                      clearTimeout(timer);
                      listeners.delete(finish);
                      done();
                    };
                    const timer = setTimeout(
                      finish,
                      settings().diagnosticsWaitMs,
                    );
                    listeners.add(finish);
                    state.waiters.set(uri, listeners);
                  });
                for (const diagnostic of state.diagnostics.get(uri) ?? [])
                  diagnostics.push({
                    file,
                    ...point(diagnostic.range.start),
                    severity:
                      ["", "error", "warning", "information", "hint"][
                        diagnostic.severity ?? 1
                      ] ?? "unknown",
                    message: diagnostic.message,
                  });
              }
              details = { diagnostics };
              text = diagnostics
                .map(
                  (d) =>
                    `${d.file}:${d.line}:${d.column} ${d.severity} ${d.message}`,
                )
                .join("\n");
            } else if (name === "code_symbols") {
              if (!args.path && !args.query)
                throw new Error("Provide path or query");
              const symbols: {
                name: string;
                kind: number;
                file: string;
                line: number;
                column: number;
              }[] = [];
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
                const langs = new Set(
                  files(root)
                    .map(language)
                    .filter((lang): lang is string => lang !== undefined),
                );
                for (const lang of langs) {
                  const state = await connection(lang, root);
                  add(
                    ((await state.client.request("workspace/symbol", {
                      query: args.query,
                    })) ?? []) as Symbol[],
                  );
                }
              }
              details = { symbols };
              text = symbols
                .map(
                  (s) =>
                    `${s.name} kind=${s.kind} ${s.file}:${s.line}:${s.column}`,
                )
                .join("\n");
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
                  .map((loc) => `${loc.file}:${loc.line}:${loc.column}`)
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
