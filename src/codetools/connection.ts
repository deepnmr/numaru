import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isRecord } from "../core/private-files.ts";
import { Client, RequestTimeout } from "./client.ts";
import { languageId, type Launch } from "./servers.ts";

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Diagnostic {
  range: Range;
  severity?: number;
  message: string;
}
interface Published {
  items: Diagnostic[];
  /** The version the server named, when it names versions. */
  version: number | undefined;
  /** The version that had been sent when this arrived. */
  sent: number;
  at: number;
}
interface Document {
  uri: string;
  text: string;
  version: number;
  publishes: number;
  published?: Published;
  pulled?: { version: number; id: string | undefined; items: Diagnostic[] };
  waiters: Set<() => void>;
}
/**
 * `confirmed`: the server's answer for the text as it is now. `earlier`: its last answer, for an older text.
 * `silent`: it said nothing about the file in time.
 */
export interface Report {
  state: "confirmed" | "earlier" | "silent";
  items: Diagnostic[];
}

/** A publish without a version may still belong to the text before; one that nothing follows for this long is taken as current. */
const settleMs = 250;
const openLimit = 100;
const tsserverRequest = "typescript.tsserverRequest";
const tsserverChecks = ["syntacticDiagnosticsSync", "semanticDiagnosticsSync", "suggestionDiagnosticsSync"];

export class Connection {
  readonly client: Client;
  private readonly documents = new Map<string, Document>();
  private pulls = false;
  private asksTsserver = false;

  constructor(launch: Launch, root: string, timeoutMs: number) {
    this.client = new Client(launch.command, launch.args, root, timeoutMs);
    this.client.onNotification = (method, params) => {
      if (method === "textDocument/publishDiagnostics") this.receive(params);
    };
  }

  async initialize(launch: Launch, root: string): Promise<void> {
    const folder = pathToFileURL(root).href;
    const answer = await this.client.request("initialize", {
      processId: process.pid,
      rootUri: folder,
      capabilities: {
        textDocument: {
          publishDiagnostics: { versionSupport: true },
          synchronization: { didSave: true },
          definition: { linkSupport: true },
          rename: { prepareSupport: true },
        },
        workspace: { configuration: true, workspaceFolders: true },
      },
      workspaceFolders: [{ uri: folder, name: "workspace" }],
      ...(launch.initialization ? { initializationOptions: launch.initialization } : {}),
    });
    const abilities = isRecord(answer) && isRecord(answer.capabilities) ? answer.capabilities : {};
    this.pulls = Boolean(abilities.diagnosticProvider);
    const commands = isRecord(abilities.executeCommandProvider) ? abilities.executeCommandProvider.commands : undefined;
    this.asksTsserver = Array.isArray(commands) && commands.includes(tsserverRequest);
    this.client.notify("initialized", {});
    this.client.notify("workspace/didChangeConfiguration", { settings: this.client.settings });
  }

  open(path: string, key: string): string {
    const uri = pathToFileURL(path).href;
    const info = statSync(path);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error("Code tools require regular files under 2 MiB");
    const text = readFileSync(path, "utf8");
    const known = this.documents.get(uri);
    if (known) {
      this.documents.delete(uri);
      this.documents.set(uri, known);
      if (known.text === text) return uri;
      known.text = text;
      known.version++;
      this.client.notify("textDocument/didChange", { textDocument: { uri, version: known.version }, contentChanges: [{ text }] });
      this.client.notify("textDocument/didSave", { textDocument: { uri }, text });
      return uri;
    }
    this.documents.set(uri, { uri, text, version: 1, publishes: 0, waiters: new Set() });
    this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: languageId(path, key), version: 1, text } });
    const [oldest] = this.documents.keys();
    if (this.documents.size > openLimit && oldest !== undefined) {
      this.client.notify("textDocument/didClose", { textDocument: { uri: oldest } });
      this.documents.delete(oldest);
    }
    return uri;
  }

  private receive(params: unknown): void {
    if (!isRecord(params) || typeof params.uri !== "string" || !Array.isArray(params.diagnostics)) return;
    const document = this.documents.get(params.uri) ?? this.documents.get(normal(params.uri));
    if (!document) return;
    document.publishes++;
    document.published = {
      items: params.diagnostics as Diagnostic[],
      version: typeof params.version === "number" ? params.version : undefined,
      sent: document.version,
      at: Date.now(),
    };
    for (const wake of [...document.waiters]) wake();
  }

  /** What the server says about an opened document, within the time given. */
  async diagnose(uri: string, waitMs: number, signal?: AbortSignal): Promise<Report> {
    const until = Date.now() + waitMs;
    let probed = 0;
    for (;;) {
      signal?.throwIfAborted();
      if (this.client.dead) throw new Error("Language server exited");
      const document = this.documents.get(uri);
      if (!document) return { state: "silent", items: [] };
      const { version, publishes, published } = document;
      const current = published !== undefined && (published.version === undefined ? published.sent === version : published.version === version);
      const settled = current ? (published.version === undefined ? published.at + settleMs - Date.now() : 0) : undefined;
      const left = until - Date.now();
      if (published && settled !== undefined && (settled <= 0 || left <= 0)) return { state: "confirmed", items: published.items };
      if (left <= 0) {
        // A probe that failed can mean new errors, so an earlier clean answer is not repeated after it.
        if (published && probed !== version) return { state: "earlier", items: published.items };
        return { state: "silent", items: [] };
      }
      if (this.pulls) {
        const report = await this.pull(document, left);
        if (document.version !== version) continue;
        if (report) return { state: "confirmed", items: report };
        if (!this.pulls) continue;
      } else if (this.asksTsserver && !current && published?.version === undefined && published?.items.length === 0 && probed !== version) {
        probed = version;
        const clean = await Promise.race([this.isClean(document, until), this.activity(document, publishes, left, signal).then(() => false)]);
        if (clean && document.version === version && document.publishes === publishes) return { state: "confirmed", items: [] };
        continue;
      }
      await this.activity(document, publishes, Math.min(settled ?? left, Math.max(0, until - Date.now())), signal);
    }
  }

  private async pull(document: Document, timeoutMs: number): Promise<Diagnostic[] | undefined> {
    const { version, pulled } = document;
    try {
      const answer = await this.client.request(
        "textDocument/diagnostic",
        { textDocument: { uri: document.uri }, ...(pulled?.id === undefined ? {} : { previousResultId: pulled.id }) },
        timeoutMs,
      );
      if (!isRecord(answer)) return undefined;
      if (answer.kind === "unchanged") {
        if (!pulled) return undefined;
        document.pulled = { ...pulled, version };
        return pulled.items;
      }
      const items = Array.isArray(answer.items) ? (answer.items as Diagnostic[]) : [];
      document.pulled = { version, id: typeof answer.resultId === "string" ? answer.resultId : undefined, items };
      return items;
    } catch (error) {
      if (error instanceof RequestTimeout) return undefined;
      const { code, message } = error as Error & { code?: number };
      if (code !== -32601 && !/unsupported|not supported|method not found|unknown request/i.test(message)) throw error;
      this.pulls = false;
      return undefined;
    }
  }

  /** The bridge does not send an empty list twice. The tsserver behind it is asked instead, and all its checks must be empty. */
  private async isClean(document: Document, until: number): Promise<boolean> {
    for (const check of tsserverChecks) {
      const left = until - Date.now();
      if (left <= 0) return false;
      try {
        const answer = await this.client.request("workspace/executeCommand", { command: tsserverRequest, arguments: [check, { file: document.uri }] }, left);
        if (!isRecord(answer) || answer.success !== true || answer.command !== check || !Array.isArray(answer.body) || answer.body.length > 0) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  private activity(document: Document, publishes: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (document.publishes !== publishes || timeoutMs <= 0) return Promise.resolve();
    return new Promise((done) => {
      const finish = () => {
        clearTimeout(timer);
        document.waiters.delete(finish);
        signal?.removeEventListener("abort", finish);
        done();
      };
      const timer = setTimeout(finish, timeoutMs);
      document.waiters.add(finish);
      signal?.addEventListener("abort", finish, { once: true });
      void this.client.closed.then(finish);
    });
  }
}

/** Servers may write the address of a file in another way than Node.js does (`%40` for `@`). */
function normal(uri: string): string {
  try {
    const url = new URL(uri);
    return url.protocol === "file:" ? pathToFileURL(decodeURIComponent(url.pathname)).href : uri;
  } catch {
    return uri;
  }
}
