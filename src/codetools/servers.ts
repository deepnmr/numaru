import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { executable } from "../core/executable.ts";

export interface Server {
  command: string;
  args: string[];
  extensions: string[];
  /** Options for the server's initialize request, laid over numaru's own. */
  initialization?: Record<string, unknown>;
}
export interface Launch {
  command: string;
  args: string[];
  initialization: Record<string, unknown> | undefined;
}

const bridge = "typescript-language-server";
export const defaults: Record<string, Server> = {
  typescript: {
    command: bridge,
    args: ["--stdio"],
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
  },
  python: {
    command: "pyright-langserver",
    args: ["--stdio"],
    extensions: [".py", ".pyi"],
  },
  go: { command: "gopls", args: [], extensions: [".go"] },
  rust: { command: "rust-analyzer", args: [], extensions: [".rs"] },
};
export const installs: Record<string, string> = {
  [bridge]: `npm install -D typescript ${bridge}`,
  "pyright-langserver": "npm install -D pyright",
  gopls: "go install golang.org/x/tools/gopls@latest",
  "rust-analyzer": "rustup component add rust-analyzer",
  "ast-grep": "npm install -D @ast-grep/cli",
};

const scripts: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
};
/** The id a server knows the language of a file by. Outside the TypeScript family it is the key of the entry. */
export const languageId = (path: string, key: string): string => scripts[extname(path)] ?? key;

/** By default the bridge starts a second tsserver and a process that downloads typings; the code tools need neither. */
const bridgeOptions = {
  tsserver: { useSyntaxServer: "never" },
  disableAutomaticTypingAcquisition: true,
};

export function mergeOptions(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const merged = new Map(Object.entries(base));
  for (const [key, value] of Object.entries(over)) {
    const below = merged.get(key);
    merged.set(key, isRecord(below) && isRecord(value) ? mergeOptions(below, value) : value);
  }
  return Object.fromEntries(merged);
}

/**
 * The project's own compiler when it is TypeScript 7 or later, which speaks LSP itself and no longer has the tsserver
 * the bridge needs. The nearest TypeScript above the file decides, inside the trusted folder only. A linked
 * node_modules is passed over: its compiler belongs to another place.
 */
export function nativeTypeScript(file: string, root: string): string | undefined {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    const bin = join(folder, "node_modules", ".bin");
    const compiler = join(bin, "tsc");
    const parts = join(folder, "node_modules", "typescript");
    if (existsSync(compiler) && existsSync(join(parts, "package.json")) && realpathSync(bin) === bin)
      return existsSync(join(parts, "lib", "tsserver.js")) ? undefined : compiler;
    if (folder === root || folder === dirname(folder)) return undefined;
  }
}

/** How the server of an entry is started for one file. Files of one language can need different programs. */
export function launchFor(key: string, server: Server, file: string, root: string): Launch {
  const own = defaults[key];
  if (key === "typescript" && own && server.command === own.command && server.args.join("\0") === own.args.join("\0")) {
    const compiler = nativeTypeScript(file, root);
    if (compiler) return { command: compiler, args: ["--lsp", "--stdio"], initialization: server.initialization };
  }
  const command = executable(server.command, root, true);
  if (!command) throw new MissingServer(server.command);
  const options = basename(server.command) === bridge ? mergeOptions(bridgeOptions, server.initialization ?? {}) : server.initialization;
  return { command, args: server.args, initialization: options };
}

export class MissingServer extends Error {
  readonly program: string;
  constructor(program: string) {
    super(`Missing language server ${program}. Install: ${installs[program] ?? `install ${program} and add it to PATH`}`);
    this.program = program;
  }
}
