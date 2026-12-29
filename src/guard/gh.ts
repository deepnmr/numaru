// A shell command that runs the GitHub CLI where the github skill of numaru has a command of its own: which one.
const maxDepth = 3;
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
const keywords = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}"]);
const wrappers = new Set(["env", "time", "nohup", "command", "exec", "sudo", "nice", "timeout"]);
/** Options of the wrappers that take the next word. */
const valued: Record<string, readonly string[]> = { env: ["-u", "-C"], exec: ["-a"], sudo: ["-u", "-g", "-C", "-D", "-h", "-p", "-U", "-r", "-t", "-T"], nice: ["-n"], timeout: ["-s", "-k"] };
const shells = new Set(["bash", "sh", "zsh"]);
/** Parts of gh that the skill does not stand in for: its own setup, logins and other tools. */
const ghOnly = new Set(["alias", "completion", "config", "extension", "skill", "copilot", "agent-task"]);
const ghOnlyPairs = new Set([
  "auth login", "auth logout", "auth refresh", "auth switch", "auth setup-git", "auth token", "repo set-default", "codespace ssh", "codespace cp",
  "codespace code", "codespace jupyter", "codespace ports", "codespace logs", "codespace rebuild", "attestation verify", "release verify", "release verify-asset",
]);
/** gh groups the skill covers; workflow runs are its run group. */
const groups = new Map<string, string>(Object.entries({ pr: "pr", issue: "issue", run: "run", workflow: "run", release: "release", repo: "repo", search: "search", api: "api", label: "label", secret: "secret", variable: "variable" }));
/** gh commands with a command of the same name in the skill. */
const alike = new Set([
  "pr view", "pr checks", "pr list", "pr create", "pr merge", "pr comment", "pr edit", "pr ready", "pr diff", "pr close", "pr review",
  "issue view", "issue list", "issue create", "issue comment", "issue edit", "issue close", "run view", "run list", "run rerun", "run cancel",
  "release view", "release list", "release create", "repo view", "repo create", "repo edit", "repo delete", "search issues", "search code",
  "search repos", "search commits", "label list", "label create", "label delete", "secret list", "secret set", "secret delete",
  "variable list", "variable set", "variable delete", "api graphql",
]);
const renamed = new Map(Object.entries({ "run watch": "run wait", "run download": "run logs", "workflow run": "run start", "search prs": "search issues" }));
/** The words of a gh command without its options; the repository may be named before the group. */
function named(args: readonly string[]): string[] {
  return args.filter((arg, at) => !arg.startsWith("-") && !["-R", "--repo"].includes(args[at - 1] ?? ""));
}

/** The simple commands of a shell line as words: quotes and backslashes are honoured, `; & | ( ) $( ) \`` and line ends separate. */
function commands(line: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const end = (command: boolean) => {
    if (word !== undefined) words.push(word);
    word = undefined;
    if (command && words.length > 0) out.push(words);
    if (command) words = [];
  };
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (char === "'" || char === '"') {
      let text = "";
      for (at++; at < line.length && line[at] !== char; at++) text += char === '"' && line[at] === "\\" && /["\\$`]/.test(line[at + 1] ?? "") ? line[++at] : line[at];
      word = (word ?? "") + text;
    } else if (char === "\\") word = (word ?? "") + (line[++at] ?? "");
    else if (char === "#" && word === undefined) at = line.includes("\n", at) ? line.indexOf("\n", at) - 1 : line.length;
    else if (/[;&|\n()`]/.test(char) || (char === "$" && line[at + 1] === "(")) end(true);
    else if (/\s/.test(char)) end(false);
    else word = (word ?? "") + char;
  }
  end(true);
  return out;
}

const base = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
/** Lines a here-document feeds to a program are text, not commands. */
const withoutHeredocs = (line: string) => line.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (all) => all.slice(0, all.indexOf("\n")));

function invocations(argv: readonly string[], depth: number): string[][] {
  let rest = argv;
  // A token set on purpose for one command is somebody's deliberate choice of identity.
  let own = false;
  while (rest.length > 0) {
    const word = rest[0]!;
    if (assignment.test(word)) {
      own ||= /^(?:GH_TOKEN|GITHUB_TOKEN)=/.test(word);
      rest = rest.slice(1);
    } else if (keywords.has(word)) rest = rest.slice(1);
    else if (wrappers.has(base(word))) {
      rest = rest.slice(1);
      while (rest[0]?.startsWith("-")) rest = rest.slice(valued[base(word)]?.includes(rest[0]) ? 2 : 1);
      if (base(word) === "timeout") rest = rest.slice(1);
    } else if (shells.has(base(word))) {
      const flag = rest.findIndex((arg, at) => at > 0 && /^-[a-z]*c$/.test(arg));
      const script = flag === -1 ? undefined : rest[flag + 1];
      return script === undefined || own || depth >= maxDepth ? [] : found(script, depth + 1);
    } else {
      if (!["gh", "gh.exe"].includes(base(word))) return [];
      const args = rest.slice(1);
      const [group = "", sub = ""] = named(args);
      return own || ghOnly.has(group) || ghOnlyPairs.has(`${group} ${sub}`) ? [] : [args];
    }
  }
  return [];
}
const found = (line: string, depth = 0): string[][] => commands(withoutHeredocs(line)).flatMap((argv) => invocations(argv, depth));

/** The first gh command of a shell line and what the github skill offers for it: a command, or its group. Undefined for none. */
export function ghCommand(line: string): { gh: string; skill: string; exact: boolean } | undefined {
  // The skill's own scripts may be named in the same line; that is the skill at work.
  if (!/(?:^|[^\w.-])gh(?:\.exe)?(?![\w.-])/.test(line) || /(?:^|[\\/])skills[\\/]github[\\/]/.test(line)) return undefined;
  for (const args of found(line)) {
    const words = named(args);
    const group = words[0] ?? "";
    const pair = words.slice(0, 2).join(" ");
    if (pair === "pr checks" && args.includes("--watch")) return { gh: "pr checks --watch", skill: "pr wait", exact: true };
    const skill = alike.has(pair) ? pair : renamed.get(pair);
    if (skill) return { gh: pair, skill, exact: true };
    if (group === "api") return { gh: "api", skill: "api rest", exact: true };
    const covered = groups.get(group);
    if (covered) return { gh: group, skill: covered, exact: false };
  }
  return undefined;
}

export function ghHint(found: { gh: string; skill: string; exact: boolean }, skillDir: string): string {
  const program = `node ${skillDir}/scripts/github.mjs`;
  const offer = found.exact ? `${program} ${found.skill} (--help after it lists the options)` : `the commands under ${program} ${found.skill} --help`;
  return `numaru: for gh ${found.gh}, the github skill has ${offer}; it pages, waits and retries for you and names the kind of an error. Said once in this session; guard.githubHint false leaves it out.`;
}
