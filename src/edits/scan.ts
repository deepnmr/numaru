// Finds the comments of a source text. It knows strings, templates, regular expressions and here-documents of each
// language well enough not to take their content for comments; it does not parse the language.

export interface Comment {
  text: string;
  /** Counted from 1 within the scanned text. */
  line: number;
}
interface Quote {
  open: string;
  close: string;
  /** May run over several lines. Any other quote without an end on its line is an ordinary character. */
  long?: boolean;
  /** A backslash is an ordinary character. */
  raw?: boolean;
}
interface Syntax {
  line?: string[];
  block?: [string, string][];
  nested?: boolean;
  quotes?: Quote[];
  /** Where a `#` may start a comment: after a space, or only as the first character of a line. */
  hash?: "word" | "line";
  heredoc?: boolean;
  /** Templates with code in them, and regular expressions. */
  script?: boolean;
  docstring?: boolean;
  /** Indented text after `|` or `>`. */
  folded?: boolean;
}

const double: Quote = { open: '"', close: '"' };
const single: Quote = { open: "'", close: "'" };
const triple: Quote = { open: '"""', close: '"""', long: true };
const triples: Quote[] = [triple, { open: "'''", close: "'''", long: true }];
const slashes: Syntax = { line: ["//"], block: [["/*", "*/"]], quotes: [double, single] };
const script: Syntax = { ...slashes, script: true };
const hash: Syntax = { line: ["#"], quotes: [double, single] };
const shell: Syntax = { line: ["#"], hash: "word", heredoc: true, quotes: [{ ...double, long: true }, { ...single, long: true, raw: true }] };
const jvm: Syntax = { ...slashes, quotes: [triple, double, single] };
const markup: Syntax = { block: [["<!--", "-->"]] };
const yaml: Syntax = { ...hash, hash: "word", folded: true };
const terraform: Syntax = { ...slashes, line: ["#", "//"], heredoc: true };
const c: Syntax = slashes;

const languages: Record<string, Syntax> = {
  js: script, jsx: script, ts: script, tsx: script, mjs: script, cjs: script, mts: script, cts: script,
  py: { ...hash, docstring: true, quotes: [...triples, double, single] },
  go: { ...slashes, quotes: [{ open: "`", close: "`", long: true, raw: true }, double, single] },
  java: jvm, kt: { ...jvm, nested: true }, scala: { ...jvm, nested: true }, groovy: { ...jvm, quotes: [...triples, double, single] },
  c, h: c, cpp: c, cc: c, cxx: c, hpp: c, proto: c, cue: { ...slashes, quotes: [...triples, double, single] },
  cs: { ...slashes, quotes: [triple, { open: '@"', close: '"', long: true, raw: true }, double, single] },
  rs: { ...slashes, nested: true, quotes: [{ open: 'r##"', close: '"##', long: true, raw: true }, { open: 'r#"', close: '"#', long: true, raw: true }, { ...double, long: true }, single] },
  swift: { ...slashes, nested: true, quotes: [triple, double] },
  php: { ...slashes, line: ["//", "#"], heredoc: true, quotes: [{ ...double, long: true }, { ...single, long: true }] },
  rb: { ...hash, block: [["\n=begin", "\n=end"]], heredoc: true },
  sh: shell, bash: shell,
  ex: { ...hash, quotes: [...triples, double, single] }, exs: { ...hash, quotes: [...triples, double, single] },
  lua: { line: ["--"], block: [["--[[", "]]"]], quotes: [{ open: "[[", close: "]]", long: true, raw: true }, double, single] },
  ml: { block: [["(*", "*)"]], nested: true, quotes: [{ ...double, long: true }] }, mli: { block: [["(*", "*)"]], nested: true, quotes: [{ ...double, long: true }] },
  sql: { line: ["--"], block: [["/*", "*/"]], quotes: [{ ...single, long: true, raw: true }, { ...double, raw: true }] },
  elm: { line: ["--"], block: [["{-", "-}"]], nested: true, quotes: [triple, double, single] },
  html: markup, htm: markup, svelte: markup,
  css: { block: [["/*", "*/"]], quotes: [double, single] },
  yaml, yml: yaml,
  toml: { ...hash, quotes: [...triples, double, { ...single, raw: true }] },
  hcl: terraform, tf: terraform,
  dockerfile: { line: ["#"], hash: "line" },
};

/** The syntax for a file name, by its ending or by the whole name. */
export function syntaxOf(path: string): Syntax | undefined {
  const name = path.split(/[\\/]/).at(-1)!.toLowerCase();
  const key = name.slice(name.lastIndexOf(".") + 1);
  return Object.hasOwn(languages, key) ? languages[key] : undefined;
}

const beforeExpression = /(?:^|=>|[=(,:[!&|?{};+\-*%~^]|\b(?:return|typeof|case|in|of|delete|void|throw|new|else|do|await|yield))\s*$/;

export function findComments(source: string, syntax: Syntax): Comment[] {
  // The leading line break lets markers that must stand at the start of a line match on the first one too.
  const text = `\n${source.replaceAll("\r\n", "\n")}`;
  const found: { at: number; text: string }[] = [];
  const quotes = syntax.quotes ?? [];
  const lineEnd = (from: number) => {
    const end = text.indexOf("\n", from);
    return end < 0 ? text.length : end;
  };
  const lineStart = (at: number) => text.lastIndexOf("\n", at - 1) + 1;
  const pending: string[] = [];

  /** Index after the closing mark, or undefined when there is none where it is allowed. */
  function quoted(at: number, { open, close, long, raw }: Quote): number | undefined {
    const limit = long ? text.length : lineEnd(at);
    for (let i = at + open.length; i < limit; i++) {
      if (!raw && text[i] === "\\") i++;
      else if (text.startsWith(close, i)) return i + close.length <= limit ? i + close.length : undefined;
    }
    return long ? text.length : undefined;
  }
  function blockEnd(at: number, open: string, close: string): number {
    let depth = 1;
    for (let i = at + open.length; i < text.length; i++) {
      if (text.startsWith(close, i)) {
        if (--depth === 0) return i + close.length;
        i += close.length - 1;
      } else if (syntax.nested && text.startsWith(open, i)) {
        depth++;
        i += open.length - 1;
      }
    }
    return text.length;
  }
  function template(at: number): number {
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "`") return i + 1;
      else if (text.startsWith("${", i)) i = code(i + 2, true) - 1;
    }
    return text.length;
  }
  function pattern(at: number): number | undefined {
    if (!beforeExpression.test(text.slice(Math.max(lineStart(at) - 1, at - 40), at))) return undefined;
    let set = false;
    for (let i = at + 1; i < lineEnd(at); i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "[") set = true;
      else if (text[i] === "]") set = false;
      else if (text[i] === "/" && !set) return i + 1;
    }
    return undefined;
  }
  function startsLine(at: number, marker: string): boolean {
    if (!text.startsWith(marker, at)) return false;
    // An address such as https://host is no comment.
    if (marker === "//") return text[at - 1] !== ":";
    if (marker !== "#") return true;
    if (syntax.hash === "word") return /[\s;(]/.test(text[at - 1] ?? " ");
    if (syntax.hash === "line") return text.slice(lineStart(at), at).trim() === "";
    return text[at + 1] !== "[" || syntax !== languages.php;
  }
  /** Skips the here-documents that were opened on the line that just ended. */
  function bodies(at: number): number {
    let next = at;
    for (const word of pending.splice(0)) {
      const end = new RegExp(`\\n[ \\t]*${word}\\b`, "g");
      end.lastIndex = next;
      const match = end.exec(text);
      if (match) next = match.index + match[0].length;
    }
    return next;
  }
  function folded(at: number): number {
    const line = text.slice(lineStart(at), at);
    if (!/(?:^|[:-]\s+)[|>][+-]?\d?[+-]?\s*(?:#.*)?$/.test(line)) return at;
    const indent = /^ */.exec(line)![0].length;
    let next = at;
    while (next < text.length) {
      const end = lineEnd(next + 1);
      const row = text.slice(next + 1, end);
      if (row.trim() !== "" && /^ */.exec(row)![0].length <= indent) break;
      next = end;
    }
    return next;
  }
  /** Reads code until the end of the text, or until the brace that closes a place in a template. */
  function code(from: number, inner: boolean): number {
    let depth = 0;
    let i = from;
    next: while (i < text.length) {
      if (text[i] === "\n") {
        const after = pending.length > 0 ? bodies(i) : syntax.folded ? folded(i) : i;
        if (after > i) {
          i = after;
          continue;
        }
      }
      const block = syntax.block?.find(([open]) => text.startsWith(open, i));
      if (block) {
        const end = blockEnd(i, ...block);
        found.push({ at: text[i] === "\n" ? i + 1 : i, text: text.slice(i, end).trim() });
        i = end;
        continue;
      }
      if (syntax.line?.some((marker) => startsLine(i, marker))) {
        const end = lineEnd(i);
        found.push({ at: i, text: text.slice(i, end).trim() });
        i = end;
        continue;
      }
      for (const quote of quotes) {
        if (!text.startsWith(quote.open, i)) continue;
        // In YAML a quote inside a word is a letter.
        if (syntax.folded && !/[\s[{,(]/.test(text[i - 1]!)) continue;
        const end = quoted(i, quote);
        if (end === undefined) continue;
        if (syntax.docstring && quote.open.length === 3 && text.slice(lineStart(i), i).trim() === "")
          found.push({ at: i, text: text.slice(i, Math.min(end, lineEnd(i))).trim() });
        i = end;
        continue next;
      }
      const char = text[i]!;
      if (syntax.script) {
        const end = char === "`" ? template(i) : char === "/" ? pattern(i) : undefined;
        if (end !== undefined) {
          i = end;
          continue;
        }
        if (inner && char === "{") depth++;
        else if (inner && char === "}" && depth-- === 0) return i + 1;
      }
      if (syntax.heredoc && char === "<") {
        const mark = (syntax.hash === "word" ? /^<<-? ?(["']?)([A-Za-z_]\w*)\1/ : /^<<<?[-~]?(["']?)([A-Za-z_]\w*)\1/).exec(text.slice(i, i + 80));
        if (mark && text[i - 1] !== "<") {
          pending.push(mark[2]!);
          i += mark[0].length;
          continue;
        }
      }
      i += char === "\\" ? 2 : 1;
    }
    return text.length;
  }
  code(0, false);

  const comments: Comment[] = [];
  let line = 0;
  let counted = 0;
  for (const { at, text: comment } of found.sort((a, b) => a.at - b.at)) {
    for (; counted < at; counted++) if (text[counted] === "\n") line++;
    comments.push({ text: comment, line });
  }
  return comments;
}
