interface Rule {
  /** An argument that would write a file or start a program. */
  refuse?: RegExp;
  /** For programs that read only when they are called in one way. */
  accept?: (args: string[]) => boolean;
}
const plain: Rule = {};

const gitReads = new Set(["diff", "log", "show", "status", "blame", "ls-files", "ls-tree", "rev-parse", "rev-list", "grep", "cat-file", "describe", "shortlog", "merge-base"]);
/** git takes unique beginnings of long options too, so beginnings are refused. */
const gitWrites = /^(?:-[^-]*O|--(?:ou|op|ext|textc|filt|exec|upload))/;

function gitOnlyReads(args: string[]): boolean {
  let at = 0;
  for (; at < args.length; at++) {
    if (args[at] === "-C") at++;
    else if (args[at] !== "--no-pager") break;
  }
  return gitReads.has(args[at] ?? "") && !args.slice(at + 1).some((arg) => gitWrites.test(arg));
}

const rules: Record<string, Rule> = {
  ...Object.fromEntries(
    ["ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "stat", "du", "basename", "dirname", "realpath", "readlink", "pwd", "cd", "echo", "cut", "tr", "nl", "cmp", "diff", "true"].map((name) => [name, plain]),
  ),
  rg: { refuse: /^--(?:pre|hostname-bin)/ },
  find: { refuse: /^-(?:exec|ok|delete|fprint|fls)/ },
  sort: { refuse: /^(?:-[^-]*[oT]|--(?:o|c|t))/ },
  sed: { accept: ([quiet, script, ...files]) => quiet === "-n" && /^(?:\d+(?:,(?:\d+|\$))?p;?)+$/.test(script ?? "") && files.every((file) => !file.startsWith("-")) },
  git: { accept: gitOnlyReads },
};

const quietOutput = /^(?:[12]?>\s?\/dev\/null|2>&1)(?=[\s|;&]|$)/;
const joint = /^(?:&&|\|\||[|;\n])/;

/** Begins a word that the shell may replace by the name of a file, which could be written like an option. */
const pattern = "\0";

/** The words of each simple command, or nothing when the line holds more than words, quotes and joints. */
function commandsOf(line: string): string[][] | undefined {
  const commands: string[][] = [[]];
  let word: string | undefined;
  const end = () => {
    if (word !== undefined) commands.at(-1)!.push(word);
    word = undefined;
  };
  for (let at = 0; at < line.length; ) {
    const rest = line.slice(at);
    const char = line[at]!;
    const skip = (word === undefined ? quietOutput.exec(rest) : joint.exec(rest)) ?? joint.exec(rest);
    if (skip) {
      end();
      if (joint.test(skip[0])) commands.push([]);
      at += skip[0].length;
    } else if (char === " " || char === "\t") {
      end();
      at++;
    } else if (char === "'" || char === '"') {
      const close = line.indexOf(char, at + 1);
      const inside = line.slice(at + 1, close);
      if (close < 0 || (char === '"' && /[$`\\!]/.test(inside))) return undefined;
      word = (word ?? "") + inside;
      at = close + 1;
    } else if (/[$`\\<>(){}&!#\r\0]/.test(char)) {
      return undefined;
    } else if (/[*?[]/.test(char) && (word === undefined || word.startsWith("-"))) {
      word = pattern + (word ?? "") + char;
      at++;
    } else {
      word = (word ?? "") + char;
      at++;
    }
  }
  end();
  return commands.filter((words) => words.length > 0);
}

/** Whether a shell line does nothing but read. What is not understood does not count as reading. */
export function onlyReads(line: string): boolean {
  const commands = commandsOf(line);
  return (
    commands !== undefined &&
    commands.length > 0 &&
    commands.every(([name = "", ...args]) => {
      const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
      if (!rule) return false;
      if (rule === plain) return true;
      if (args.some((arg) => arg.startsWith(pattern) || rule.refuse?.test(arg))) return false;
      return rule.accept?.(args) ?? true;
    })
  );
}
