// Which checks a shell command really runs. The program and its subcommand decide, never a word that only names a check:
// `echo "tests pass"` runs no test, `timeout 60 bun test` runs one.
export type CheckKind = "test" | "typecheck" | "lint" | "build" | "run" | "lsp" | "lookup";

/** Wrappers inside wrappers (`ssh host bash -c "…"`) are followed this deep. */
const maxDepth = 3;

/** The simple commands of a line, as their words. Quotes and backslashes are honoured; `( ) $( ) \`` only separate. */
export function commands(line: string): string[][] {
  return parse(line).map(({ words }) => words);
}

/** The simple commands with the depth of the subshell, `( )` or `$( )`, that each one runs in. */
function parse(line: string): { words: string[]; depth: number }[] {
  const out: { words: string[]; depth: number }[] = [];
  let depth = 0;
  let words: string[] = [];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) out.push({ words, depth });
    words = [];
  };
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (char === "'") {
      const close = line.indexOf("'", at + 1);
      const to = close === -1 ? line.length : close;
      word = (word ?? "") + line.slice(at + 1, to);
      at = to;
    } else if (char === '"') {
      let text = "";
      for (at++; at < line.length && line[at] !== '"'; at++)
        text += line[at] === "\\" && /["\\$`]/.test(line[at + 1] ?? "") ? line[++at] : line[at];
      word = (word ?? "") + text;
    } else if (char === "\\") word = (word ?? "") + (line[++at] ?? "");
    else if (char === "#" && word === undefined) {
      const next = line.indexOf("\n", at);
      at = next === -1 ? line.length : next - 1;
    } else if (/[;&|\n()`]/.test(char) || (char === "$" && line[at + 1] === "(")) {
      endCommand();
      if (char === "(" || char === "$") depth++;
      else if (char === ")") depth = Math.max(0, depth - 1);
      if (char === "$") at++;
    }
    else if (/\s/.test(char)) endWord();
    else word = (word ?? "") + char;
  }
  endCommand();
  return out;
}

const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
const keywords = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done"]);
const lookups = new Set(["rg", "grep", "egrep", "fgrep", "cat", "head", "tail", "less", "ls", "find", "fd", "sg", "ast-grep", "wc", "tree"]);
const runners = new Set(["npm", "pnpm", "yarn", "bun"]);
const packageExec = new Set(["npx", "bunx", "pnpx"]);
const pythonRunners = new Set(["uv", "poetry", "pdm", "pipx", "hatch", "rye"]);
const shells = new Set(["bash", "sh", "zsh", "dash"]);
/** Options of wrappers that take the next word as their value. */
const valued: Record<string, Set<string>> = {
  env: new Set(["-u", "-C", "-P", "--unset", "--chdir"]),
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-U", "-T"]),
  time: new Set(["-f", "-o"]),
  nice: new Set(["-n"]),
  timeout: new Set(["-k", "-s", "--kill-after", "--signal"]),
  ssh: new Set("BbcDEeFIiJLlmOoPpQRSWw".split("").map((letter) => `-${letter}`)),
  make: new Set(["-C", "-f", "-I", "-o", "-W", "--directory", "--file", "--makefile"]),
};
const passthrough = new Set(["env", "time", "nohup", "command", "exec", "sudo", "nice", "stdbuf"]);

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const skip = (words: readonly string[], from: number, flags?: Set<string>) => {
  let at = from;
  while (at < words.length && words[at]!.startsWith("-")) at += flags?.has(words[at]!) ? 2 : 1;
  return words.slice(at);
};

/** What a script, target or file name says it is. */
export function named(name: string): CheckKind | undefined {
  const word = base(name).toLowerCase();
  if (/^(?:test|tests|spec|e2e|check:test)(?:[:_.-]|$)|[_.-](?:test|tests|spec)(?:[:_.-]|$)/.test(word) || /(?:^|\/)(?:e2e|live)\//.test(name)) return "test";
  if (/^(?:typecheck|type-check|check-types|types|tsc)(?:[:_.-]|$)/.test(word)) return "typecheck";
  if (/^(?:lint|check-lint|eslint)(?:[:_.-]|$)/.test(word)) return "lint";
  if (/^(?:build|compile|bundle)(?:[:_.-]|$)/.test(word)) return "build";
  return undefined;
}

export interface Project {
  /** Scripts of the project's package.json, by name. */
  scripts: Record<string, string>;
  /** The folder of the session. */
  folder?: string;
}

const temporary = /^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)(?:\/|$)/;
const within = (path: string, folder: string) => path === folder.replace(/\/$/, "") || path.startsWith(`${folder.replace(/\/$/, "")}/`);
/** A copy in a temporary folder, such as a worktree of an older commit, is another tree: its checks say nothing of this one. */
function elsewhere(given: string | undefined, folder: string | undefined): boolean {
  // The shell would put the temporary folder in place of the variable.
  const tmp = process.env.TMPDIR || "/tmp";
  const target = given?.replace(/^\$(?:TMPDIR\b|\{TMPDIR\})/, tmp);
  if (target === undefined || !(temporary.test(target) || within(target, tmp))) return false;
  return folder === undefined || !within(target, folder);
}
/** Options by which a program works in another folder than the shell's. */
const placing = new Set(["-C", "--prefix", "--cwd", "--dir", "--directory", "--manifest-path"]);
const placed = (argv: readonly string[], folder: string | undefined) =>
  argv.some((word, at) => {
    const [name, value] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word, argv[at + 1]];
    return placing.has(name) && elsewhere(value, folder);
  });

function script(name: string | undefined, project: Project, depth: number): CheckKind[] {
  if (name === undefined) return [];
  const kind = named(name);
  if (kind) return [kind];
  const body = project.scripts[name];
  return body !== undefined && depth < maxDepth ? kinds(body, project, depth + 1) : [];
}

function tool(program: string, rest: readonly string[], project: Project, depth: number): CheckKind[] {
  const [first = "", second] = rest;
  if (["vitest", "jest", "mocha", "ava", "pytest", "tox", "nox", "rspec", "phpunit", "ctest"].includes(program)) return ["test"];
  if (["tsc", "tsgo", "mypy", "pyright", "vue-tsc"].includes(program)) return ["typecheck"];
  if (["eslint", "oxlint", "ruff", "golangci-lint", "shellcheck", "stylelint", "markdownlint"].includes(program)) return ["lint"];
  if (program === "biome" && ["check", "lint", "ci"].includes(first)) return ["lint"];
  if (program === "prettier" && rest.includes("--check")) return ["lint"];
  if (["webpack", "rollup", "esbuild", "tsup"].includes(program)) return ["build"];
  if ((program === "vite" || program === "next" || program === "astro") && first === "build") return ["build"];
  if (program === "playwright" && first === "test") return ["test"];
  if (program === "cargo") return ({ test: ["test"], nextest: ["test"], check: ["typecheck"], clippy: ["lint"], build: ["build"] } as Record<string, CheckKind[]>)[first] ?? [];
  if (program === "go") return ({ test: ["test"], vet: ["typecheck"], build: ["build"] } as Record<string, CheckKind[]>)[first] ?? [];
  if (program === "deno") return first === "test" ? ["test"] : first === "check" ? ["typecheck"] : first === "lint" ? ["lint"] : [];
  if (["dotnet", "mvn", "gradle", "./gradlew", "swift"].includes(program)) return first === "test" ? ["test"] : first === "build" ? ["build"] : [];
  if (["make", "just", "task"].includes(program)) {
    const target = skip(rest, 0, valued[program])[0];
    return target === undefined ? (program === "make" ? ["build"] : []) : script(target, { scripts: {} }, depth);
  }
  if (program === "gh") {
    if (first === "pr" && second === "checks") return ["test"];
    if (first === "run" && (second === "view" || second === "watch")) return ["test"];
    return [];
  }
  if (runners.has(program)) {
    if (program === "bun" && first === "test") return ["test"];
    if (program === "bun" && first === "build") return ["build"];
    if (first === "run" || first === "run-script") return script(skip(rest, 1)[0], project, depth);
    if (first === "test" || first === "t") return ["test"];
    // yarn and bun also run a script by its bare name.
    if ((program === "yarn" || program === "bun") && Object.hasOwn(project.scripts, first)) return script(first, project, depth);
  }
  if (["node", "bun", "tsx", "ts-node", "deno"].includes(program)) {
    const file = skip(rest, program === "deno" && first === "run" ? 1 : 0)[0];
    const kind = file === undefined ? undefined : named(file);
    return kind ? [kind] : [];
  }
  if (lookups.has(program)) return ["lookup"];
  if (program === "git" && ["grep", "show", "log", "diff", "blame", "ls-files"].includes(first)) return ["lookup"];
  return [];
}

function words(argv: readonly string[], project: Project, depth: number): CheckKind[] {
  let rest = argv;
  while (rest.length > 0 && (assignment.test(rest[0]!) || keywords.has(rest[0]!))) rest = rest.slice(1);
  if (rest.length === 0) return [];
  const program = base(rest[0]!);
  const tail = rest.slice(1);
  if (program === "env" && tail.includes("-S")) return depth < maxDepth ? kinds(tail.slice(tail.indexOf("-S") + 1).join(" "), project, depth + 1) : [];
  if (program === "timeout") return words(skip(tail, 0, valued.timeout).slice(1), project, depth);
  if (passthrough.has(program)) return words(skip(tail, 0, valued[program]), project, depth);
  if (packageExec.has(program)) return words(tail.filter((word) => !word.startsWith("-")), project, depth);
  if ((program === "bun" && tail[0] === "x") || (["pnpm", "npm"].includes(program) && tail[0] === "exec") || (program === "yarn" && tail[0] === "dlx"))
    return words(skip(tail, 1), project, depth);
  if (pythonRunners.has(program) && tail[0] === "run") return words(skip(tail, 1), project, depth);
  if (/^python(?:3(?:\.\d+)?)?$/.test(program)) {
    const module = tail.indexOf("-m");
    return module === -1 ? [] : words(tail.slice(module + 1), project, depth);
  }
  if (shells.has(program)) {
    const flag = tail.findIndex((word) => /^-[a-z]*c$/.test(word));
    const body = flag === -1 ? undefined : tail[flag + 1];
    return body === undefined || depth >= maxDepth ? [] : kinds(body, project, depth + 1);
  }
  if (program === "ssh") {
    const after = skip(tail, 0, valued.ssh);
    const remote = after.slice(after[1] === "--" ? 2 : 1);
    return remote.length === 0 || depth >= maxDepth ? [] : kinds(remote.join(" "), project, depth + 1);
  }
  return tool(program, tail, project, depth);
}

/** The kinds of checks a command line runs, each once. */
export function kinds(line: string, project: Project = { scripts: {} }, depth = 0): CheckKind[] {
  const found: CheckKind[] = [];
  // Where each open subshell stands, and what its pushd left behind: a cd inside one ends with it.
  const shells: { away: boolean; stack: boolean[] }[] = [{ away: false, stack: [] }];
  for (const { words: argv, depth: inner } of parse(line)) {
    shells.length = Math.min(shells.length, inner + 1);
    while (shells.length <= inner) shells.push({ away: shells.at(-1)!.away, stack: [...shells.at(-1)!.stack] });
    const shell = shells[inner]!;
    if (argv[0] === "cd") shell.away = elsewhere(argv[1], project.folder);
    else if (argv[0] === "pushd") {
      shell.stack.push(shell.away);
      shell.away = elsewhere(argv[1], project.folder);
    } else if (argv[0] === "popd") shell.away = shell.stack.pop() ?? false;
    if (!shell.away && !placed(argv, project.folder)) for (const kind of words(argv, project, depth)) if (!found.includes(kind)) found.push(kind);
  }
  return found;
}
